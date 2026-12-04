'use strict'

const { describe, it, before } = require('mocha')
const assert = require('node:assert')
const AsyncLocalStorage = require('node:async_hooks').AsyncLocalStorage
const { createHash } = require('node:crypto')
const { once } = require('node:events')
const http = require('node:http')
const zlib = require('node:zlib')
const onFinished = require('on-finished')
const request = require('supertest')

const bodyParser = require('..')
const json = require('body-parser/json')

const hasZstandardSupport = 'createZstdDecompress' in zlib
const zstandardit = hasZstandardSupport ? it : it.skip
const nozstandardit = !hasZstandardSupport ? it : it.skip

describe('bodyParser.json()', function () {
  it('should parse JSON', function (done) {
    request(createServer())
      .post('/')
      .set('Content-Type', 'application/json')
      .send('{"user":"tobi"}')
      .expect(200, '{"user":"tobi"}', done)
  })

  it('should handle Content-Length: 0', function (done) {
    request(createServer())
      .get('/')
      .set('Content-Type', 'application/json')
      .set('Content-Length', '0')
      .expect(200, '{}', done)
  })

  it('should handle empty message-body', function (done) {
    request(createServer())
      .get('/')
      .set('Content-Type', 'application/json')
      .set('Transfer-Encoding', 'chunked')
      .expect(200, '{}', done)
  })

  it('should handle no message-body', function (done) {
    request(createServer())
      .get('/')
      .set('Content-Type', 'application/json')
      .unset('Transfer-Encoding')
      .expect(200, 'undefined', done)
  })

  it('should 400 when only whitespace', function (done) {
    request(createServer())
      .post('/')
      .set('Content-Type', 'application/json')
      .send('  \n')
      .expect(400, '[entity.parse.failed] ' + parseError(' '), done)
  })

  it('should 400 when invalid content-length', function (done) {
    const jsonParser = bodyParser.json()
    const server = createServer(function (req, res, next) {
      req.headers['content-length'] = '20' // bad length
      jsonParser(req, res, next)
    })

    request(server)
      .post('/')
      .set('Content-Type', 'application/json')
      .send('{"str":')
      .expect(400, /content length/, done)
  })

  it('should handle consumed request', function (done) {
    const jsonParser = bodyParser.json()
    const server = createServer(function (req, res, next) {
      req.on('end', function () {
        jsonParser(req, res, next)
      })
      req.resume()
    })

    request(server)
      .post('/')
      .set('Content-Type', 'application/json')
      .send('{"user":"tobi"}')
      .expect(200, 'undefined', done)
  })

  it('should handle duplicated middleware', function (done) {
    const jsonParser = bodyParser.json()
    const server = createServer(function (req, res, next) {
      jsonParser(req, res, function (err) {
        if (err) return next(err)
        jsonParser(req, res, next)
      })
    })

    request(server)
      .post('/')
      .set('Content-Type', 'application/json')
      .send('{"user":"tobi"}')
      .expect(200, '{"user":"tobi"}', done)
  })

  describe('when JSON is invalid', function () {
    before(function () {
      this.server = createServer()
    })

    it('should 400 for bad token', function (done) {
      request(this.server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{:')
        .expect(400, '[entity.parse.failed] ' + parseError('{:'), done)
    })

    it('should 400 for incomplete', function (done) {
      request(this.server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{"user"')
        .expect(400, '[entity.parse.failed] ' + parseError('{"user"'), done)
    })

    it('should include original body on error object', function (done) {
      request(this.server)
        .post('/')
        .set('Content-Type', 'application/json')
        .set('X-Error-Property', 'body')
        .send(' {"user"')
        .expect(400, ' {"user"', done)
    })
  })

  describe('with limit option', function () {
    it('should 413 when over limit with Content-Length', function (done) {
      const buf = Buffer.alloc(1024, '.')
      request(createServer({ limit: '1kb' }))
        .post('/')
        .set('Content-Type', 'application/json')
        .set('Content-Length', '1034')
        .send(JSON.stringify({ str: buf.toString() }))
        .expect(413, '[entity.too.large] request entity too large', done)
    })

    it('should 413 when over limit with chunked encoding', function (done) {
      const buf = Buffer.alloc(1024, '.')
      const server = createServer({ limit: '1kb' })
      const test = request(server).post('/')
      test.set('Content-Type', 'application/json')
      test.set('Transfer-Encoding', 'chunked')
      test.write('{"str":')
      test.write('"' + buf.toString() + '"}')
      test.expect(413, done)
    })

    it('should 413 when inflated body over limit', function (done) {
      const server = createServer({ limit: '1kb' })
      const test = request(server).post('/')
      test.set('Content-Encoding', 'gzip')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('1f8b080000000000000aab562a2e2952b252d21b05a360148c58a0540b0066f7ce1e0a040000', 'hex'))
      test.expect(413, done)
    })

    it('should accept number of bytes', function (done) {
      const buf = Buffer.alloc(1024, '.')
      request(createServer({ limit: 1024 }))
        .post('/')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ str: buf.toString() }))
        .expect(413, done)
    })

    it('should not change when options altered', function (done) {
      const buf = Buffer.alloc(1024, '.')
      const options = { limit: '1kb' }
      const server = createServer(options)

      options.limit = '100kb'

      request(server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ str: buf.toString() }))
        .expect(413, done)
    })

    it('should not hang response', function (done) {
      const buf = Buffer.alloc(10240, '.')
      const server = createServer({ limit: '8kb' })
      const test = request(server).post('/')
      test.set('Content-Type', 'application/json')
      test.write(buf)
      test.write(buf)
      test.write(buf)
      test.expect(413, done)
    })

    it('should not error when inflating', function (done) {
      const server = createServer({ limit: '1kb' })
      const test = request(server).post('/')
      test.set('Content-Encoding', 'gzip')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('1f8b080000000000000aab562a2e2952b252d21b05a360148c58a0540b0066f7ce1e0a0400', 'hex'))
      test.expect(413, done)
    })
  })

  // @see https://github.com/expressjs/body-parser/security/advisories/GHSA-27r3-jxmh-p828
  // Uses a raw socket (not supertest) so the trailing bytes reach the decoder
  // after it has already finished the valid frame, which is what triggers the
  // crash. A valid frame alone decodes and responds; the trailing bytes then
  // error on the finished decoder and, without the fix, that error is uncaught.
  describe('with trailing bytes after a compressed body', function () {
    it('should finish the request when the decompressor finishes early', async function () {
      const jsonParser = json()
      const first = Buffer.concat([
        zlib.deflateSync(Buffer.from('{"a":1}')),
        Buffer.from([0x00])
      ])
      const trailing = Buffer.alloc(1024)
      let client

      const server = createServer(function (req, res, next) {
        jsonParser(req, res, function (err) {
          if (err) return next(err)
          // Downstream middleware waits for the entire HTTP request to finish.
          onFinished(req, next)
          client.end(trailing)
        })
      })

      try {
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')

        const response = await new Promise(function (resolve, reject) {
          client = http.request({
            host: '127.0.0.1',
            port: server.address().port,
            method: 'POST',
            agent: false,
            headers: {
              'Content-Type': 'application/json',
              'Content-Encoding': 'deflate',
              'Content-Length': first.length + trailing.length
            }
          }, function (res) {
            let body = ''
            res.setEncoding('utf8')
            res.on('data', function (chunk) { body += chunk })
            res.on('error', reject)
            res.on('end', function () { resolve({ res, body }) })
          })
          client.on('error', reject)
          client.setTimeout(1000, function () {
            client.destroy(new Error('Timed out waiting for the HTTP request to finish'))
          })
          client.write(first)
        })

        assert.strictEqual(response.res.statusCode, 200)
        assert.strictEqual(response.body, '{"a":1}')
      } finally {
        if (client) client.destroy()
        await new Promise(function (resolve) { server.close(resolve) })
      }
    })

    it('should preserve other consumers of the request body', async function () {
      const jsonParser = json()
      const first = Buffer.concat([
        zlib.deflateSync(Buffer.from('{"a":1}')),
        Buffer.from([0x00])
      ])
      const trailing = Buffer.alloc(1024)
      const expectedHash = createHash('sha256').update(first).update(trailing).digest('hex')
      let client

      const server = createServer(function (req, res, next) {
        // A second middleware hashes the raw request for an audit log.
        const hash = createHash('sha256')
        req.pipe(hash)

        jsonParser(req, res, function (err) {
          if (err) return next(err)
          hash.once('finish', function () {
            res.setHeader('X-Body-SHA256', hash.digest('hex'))
            next()
          })
          // Ensure the last bytes arrive after the decompressor has finished.
          client.end(trailing)
        })
      })

      try {
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')

        const response = await new Promise(function (resolve, reject) {
          client = http.request({
            host: '127.0.0.1',
            port: server.address().port,
            method: 'POST',
            agent: false,
            headers: {
              'Content-Type': 'application/json',
              'Content-Encoding': 'deflate',
              'Content-Length': first.length + trailing.length
            }
          }, function (res) {
            let body = ''
            res.setEncoding('utf8')
            res.on('data', function (chunk) { body += chunk })
            res.on('error', reject)
            res.on('end', function () { resolve({ res, body }) })
          })
          client.on('error', reject)
          client.setTimeout(1000, function () {
            client.destroy(new Error('Timed out waiting for the request body hash'))
          })
          client.write(first)
        })

        assert.strictEqual(response.res.statusCode, 200)
        assert.strictEqual(response.body, '{"a":1}')
        assert.strictEqual(response.res.headers['x-body-sha256'], expectedHash)
      } finally {
        if (client) client.destroy()
        await new Promise(function (resolve) { server.close(resolve) })
      }
    })

    it('should not crash on trailing bytes after a gzip body', function (done) {
      const server = createServer()
      server.listen(0, '127.0.0.1', function () {
        const port = server.address().port
        const body = Buffer.concat([
          zlib.gzipSync(Buffer.from('{"a":1}')),
          Buffer.from([0x00]),
          Buffer.alloc(100 * 1024, 0x58)
        ])
        const req = http.request({
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/',
          headers: {
            'Content-Type': 'application/json',
            'Content-Encoding': 'gzip',
            'Content-Length': body.length
          }
        }, function (res) {
          let data = ''
          res.on('data', function (c) { data += c })
          res.on('end', function () {
            // let the trailing bytes reach the finished decoder before asserting
            setTimeout(function () {
              server.close()
              assert.strictEqual(res.statusCode, 200)
              assert.strictEqual(data, '{"a":1}')
              done()
            }, 200)
          })
        })
        req.on('error', done)
        req.end(body)
      })
    })

    it('should not crash when an unsupported charset rejects a compressed body', function (done) {
      const server = createServer({ verify: function () {} })
      server.listen(0, '127.0.0.1', function () {
        const port = server.address().port
        const body = Buffer.concat([
          zlib.gzipSync(Buffer.from('{"a":1}')),
          Buffer.from([0x00]),
          Buffer.alloc(100 * 1024, 0x58)
        ])
        const req = http.request({
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/',
          headers: {
            'Content-Type': 'application/json; charset=utf-999',
            'Content-Encoding': 'gzip',
            'Content-Length': body.length
          }
        }, function (res) {
          res.on('data', function () {})
          res.on('end', function () {
            setTimeout(function () {
              server.close()
              assert.strictEqual(res.statusCode, 415)
              done()
            }, 200)
          })
        })
        req.on('error', done)
        req.end(body)
      })
    })
  })

  describe('with inflate option', function () {
    describe('when false', function () {
      before(function () {
        this.server = createServer({ inflate: false })
      })

      it('should not accept content-encoding', function (done) {
        const test = request(this.server).post('/')
        test.set('Content-Encoding', 'gzip')
        test.set('Content-Type', 'application/json')
        test.write(Buffer.from('1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000', 'hex'))
        test.expect(415, '[encoding.unsupported] content encoding unsupported', done)
      })
    })

    describe('when true', function () {
      before(function () {
        this.server = createServer({ inflate: true })
      })

      it('should accept content-encoding', function (done) {
        const test = request(this.server).post('/')
        test.set('Content-Encoding', 'gzip')
        test.set('Content-Type', 'application/json')
        test.write(Buffer.from('1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000', 'hex'))
        test.expect(200, '{"name":"论"}', done)
      })
    })
  })

  describe('with strict option', function () {
    describe('when undefined', function () {
      before(function () {
        this.server = createServer()
      })

      it('should 400 on primitives', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .send('true')
          .expect(400, '[entity.parse.failed] ' + parseError('#rue').replace(/#/g, 't'), done)
      })
    })

    describe('when false', function () {
      before(function () {
        this.server = createServer({ strict: false })
      })

      it('should parse primitives', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .send('true')
          .expect(200, 'true', done)
      })
    })

    describe('when true', function () {
      before(function () {
        this.server = createServer({ strict: true })
      })

      it('should not parse primitives', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .send('true')
          .expect(400, '[entity.parse.failed] ' + parseError('#rue').replace(/#/g, 't'), done)
      })

      it('should not parse primitives with leading whitespaces', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .send('    true')
          .expect(400, '[entity.parse.failed] ' + parseError('    #rue').replace(/#/g, 't'), done)
      })

      it('should allow leading whitespaces in JSON', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .send('   { "user": "tobi" }')
          .expect(200, '{"user":"tobi"}', done)
      })

      it('should handle all RFC 7159 whitespace characters before JSON', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .send('\x20\x09\x0a\x0d{ "user": "tobi" }')
          .expect(200, '{"user":"tobi"}', done)
      })

      it('should error on body with only RFC 7159 whitespace characters', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .send('\x20\x09\x0a\x0d')
          .expect(400, '[entity.parse.failed] ' + parseError('\x20\x09\x0a\x0d'), done)
      })

      it('should include correct message in stack trace', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .set('X-Error-Property', 'stack')
          .send('true')
          .expect(400)
          .expect(shouldContainInBody(parseError('#rue').replace(/#/g, 't')))
          .end(done)
      })
    })
  })

  describe('with type option', function () {
    describe('when "application/vnd.api+json"', function () {
      before(function () {
        this.server = createServer({ type: 'application/vnd.api+json' })
      })

      it('should parse JSON for custom type', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/vnd.api+json')
          .send('{"user":"tobi"}')
          .expect(200, '{"user":"tobi"}', done)
      })

      it('should ignore standard type', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .send('{"user":"tobi"}')
          .expect(200, 'undefined', done)
      })
    })

    describe('when ["application/json", "application/vnd.api+json"]', function () {
      before(function () {
        this.server = createServer({
          type: ['application/json', 'application/vnd.api+json']
        })
      })

      it('should parse JSON for "application/json"', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/json')
          .send('{"user":"tobi"}')
          .expect(200, '{"user":"tobi"}', done)
      })

      it('should parse JSON for "application/vnd.api+json"', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/vnd.api+json')
          .send('{"user":"tobi"}')
          .expect(200, '{"user":"tobi"}', done)
      })

      it('should ignore "application/x-json"', function (done) {
        request(this.server)
          .post('/')
          .set('Content-Type', 'application/x-json')
          .send('{"user":"tobi"}')
          .expect(200, 'undefined', done)
      })
    })

    describe('when a function', function () {
      it('should parse when truthy value returned', function (done) {
        const server = createServer({ type: accept })

        function accept (req) {
          return req.headers['content-type'] === 'application/vnd.api+json'
        }

        request(server)
          .post('/')
          .set('Content-Type', 'application/vnd.api+json')
          .send('{"user":"tobi"}')
          .expect(200, '{"user":"tobi"}', done)
      })

      it('should work without content-type', function (done) {
        const server = createServer({ type: accept })

        function accept (req) {
          return true
        }

        const test = request(server).post('/')
        test.write('{"user":"tobi"}')
        test.expect(200, '{"user":"tobi"}', done)
      })

      it('should not invoke without a body', function (done) {
        const server = createServer({ type: accept })

        function accept (req) {
          throw new Error('oops!')
        }

        request(server)
          .get('/')
          .expect(200, done)
      })
    })
  })

  describe('with verify option', function () {
    it('should assert value if function', function () {
      assert.throws(createServer.bind(null, { verify: 'lol' }),
        /TypeError: option verify must be function/)
    })

    it('should error from verify', function (done) {
      const server = createServer({
        verify: function (req, res, buf) {
          if (buf[0] === 0x5b) throw new Error('no arrays')
        }
      })

      request(server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send('["tobi"]')
        .expect(403, '[entity.verify.failed] no arrays', done)
    })

    it('should allow custom codes', function (done) {
      const server = createServer({
        verify: function (req, res, buf) {
          if (buf[0] !== 0x5b) return
          const err = new Error('no arrays')
          err.status = 400
          throw err
        }
      })

      request(server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send('["tobi"]')
        .expect(400, '[entity.verify.failed] no arrays', done)
    })

    it('should allow custom type', function (done) {
      const server = createServer({
        verify: function (req, res, buf) {
          if (buf[0] !== 0x5b) return
          const err = new Error('no arrays')
          err.type = 'foo.bar'
          throw err
        }
      })

      request(server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send('["tobi"]')
        .expect(403, '[foo.bar] no arrays', done)
    })

    it('should include original body on error object', function (done) {
      const server = createServer({
        verify: function (req, res, buf) {
          if (buf[0] === 0x5b) throw new Error('no arrays')
        }
      })

      request(server)
        .post('/')
        .set('Content-Type', 'application/json')
        .set('X-Error-Property', 'body')
        .send('["tobi"]')
        .expect(403, '["tobi"]', done)
    })

    it('should allow pass-through', function (done) {
      const server = createServer({
        verify: function (req, res, buf) {
          if (buf[0] === 0x5b) throw new Error('no arrays')
        }
      })

      request(server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{"user":"tobi"}')
        .expect(200, '{"user":"tobi"}', done)
    })

    it('should work with different charsets', function (done) {
      const server = createServer({
        verify: function (req, res, buf) {
          if (buf[0] === 0x5b) throw new Error('no arrays')
        }
      })

      const test = request(server).post('/')
      test.set('Content-Type', 'application/json; charset=utf-16')
      test.write(Buffer.from('feff007b0022006e0061006d00650022003a00228bba0022007d', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should 415 on unknown charset prior to verify', function (done) {
      const server = createServer({
        verify: function (req, res, buf) {
          throw new Error('unexpected verify call')
        }
      })

      const test = request(server).post('/')
      test.set('Content-Type', 'application/json; charset=x-bogus')
      test.write(Buffer.from('00000000', 'hex'))
      test.expect(415, '[charset.unsupported] unsupported charset "X-BOGUS"', done)
    })
  })

  describe('async local storage', function () {
    before(function () {
      const jsonParser = bodyParser.json()
      const store = { foo: 'bar' }

      this.server = createServer(function (req, res, next) {
        const asyncLocalStorage = new AsyncLocalStorage()

        asyncLocalStorage.run(store, function () {
          jsonParser(req, res, function (err) {
            const local = asyncLocalStorage.getStore()

            if (local) {
              res.setHeader('x-store-foo', String(local.foo))
            }

            next(err)
          })
        })
      })
    })

    it('should persist store', function (done) {
      request(this.server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{"user":"tobi"}')
        .expect(200)
        .expect('x-store-foo', 'bar')
        .expect('{"user":"tobi"}')
        .end(done)
    })

    it('should persist store when unmatched content-type', function (done) {
      request(this.server)
        .post('/')
        .set('Content-Type', 'application/fizzbuzz')
        .send('buzz')
        .expect(200)
        .expect('x-store-foo', 'bar')
        .expect('undefined')
        .end(done)
    })

    it('should persist store when inflated', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'gzip')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000', 'hex'))
      test.expect(200)
      test.expect('x-store-foo', 'bar')
      test.expect('{"name":"论"}')
      test.end(done)
    })

    it('should persist store when inflate error', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'gzip')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('1f8b080000000000000bab56cc4d55b2527ab16e97522d00515be1cc0e000000', 'hex'))
      test.expect(400)
      test.expect('x-store-foo', 'bar')
      test.end(done)
    })

    it('should persist store when parse error', function (done) {
      request(this.server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{"user":')
        .expect(400)
        .expect('x-store-foo', 'bar')
        .end(done)
    })

    it('should persist store when limit exceeded', function (done) {
      request(this.server)
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{"user":"' + Buffer.alloc(1024 * 100, '.').toString() + '"}')
        .expect(413)
        .expect('x-store-foo', 'bar')
        .end(done)
    })
  })

  describe('charset', function () {
    before(function () {
      this.server = createServer()
    })

    it('should parse utf-8', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Type', 'application/json; charset=utf-8')
      test.write(Buffer.from('7b226e616d65223a22e8aeba227d', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should parse utf-16', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Type', 'application/json; charset=utf-16')
      test.write(Buffer.from('feff007b0022006e0061006d00650022003a00228bba0022007d', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should parse utf-32', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Type', 'application/json; charset=utf-32')
      test.write(Buffer.from('fffe00007b000000220000006e000000610000006d00000065000000220000003a00000022000000ba8b0000220000007d000000', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should parse when content-length != char length', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Type', 'application/json; charset=utf-8')
      test.set('Content-Length', '13')
      test.write(Buffer.from('7b2274657374223a22c3a5227d', 'hex'))
      test.expect(200, '{"test":"å"}', done)
    })

    it('should default to utf-8', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('7b226e616d65223a22e8aeba227d', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should fail on unknown charset', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Type', 'application/json; charset=koi8-r')
      test.write(Buffer.from('7b226e616d65223a22cec5d4227d', 'hex'))
      test.expect(415, '[charset.unsupported] unsupported charset "KOI8-R"', done)
    })
  })

  describe('encoding', function () {
    before(function () {
      this.server = createServer({ limit: '1kb' })
    })

    it('should parse without encoding', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('7b226e616d65223a22e8aeba227d', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should support identity encoding', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'identity')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('7b226e616d65223a22e8aeba227d', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should support gzip encoding', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'gzip')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should handle an aborted compressed request', async function () {
      const jsonParser = bodyParser.json()
      let calls = 0
      let incoming
      let listenersBeforeRead
      let error
      let closed = false
      let client
      let timer
      let complete
      const completed = new Promise(function (resolve, reject) {
        complete = resolve
        timer = setTimeout(function () {
          reject(new Error('Timed out waiting for middleware after request abort'))
        }, 1000)
      })
      const server = createServer(function (req, res) {
        incoming = req
        listenersBeforeRead = req.listeners('close')
        req.once('close', function () {
          closed = true
          if (calls) complete()
        })
        // Wait for the server to receive an incomplete compressed frame.
        req.once('data', function () { client.destroy() })
        jsonParser(req, res, function (err) {
          calls++
          error = err
          if (closed) complete()
        })
      })

      try {
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')

        const body = zlib.gzipSync(Buffer.from('{"user":"tobi"}'))
        client = http.request({
          host: '127.0.0.1',
          port: server.address().port,
          method: 'POST',
          agent: false,
          headers: {
            'Content-Type': 'application/json',
            'Content-Encoding': 'gzip',
            'Content-Length': body.length
          }
        })
        // Closing before a response produces an expected ECONNRESET.
        client.on('error', function () {})
        client.write(body.subarray(0, Math.floor(body.length / 2)))

        await completed
        await new Promise(function (resolve) { setImmediate(resolve) })

        assert.strictEqual(calls, 1)
        assert.strictEqual(error.status, 400)
        assert.strictEqual(error.type, 'request.aborted')
        assert.strictEqual(error.code, 'ECONNABORTED')
        assert.strictEqual(incoming.destroyed, true)
        assert.strictEqual(incoming.complete, false)
        assert.strictEqual(incoming.body, undefined)
        assert.deepStrictEqual(incoming.listeners('close'), listenersBeforeRead)
      } finally {
        clearTimeout(timer)
        if (client) client.destroy()
        await new Promise(function (resolve) { server.close(resolve) })
      }
    })

    it('should handle an aborted compressed request with verify', async function () {
      let verified = false
      const jsonParser = bodyParser.json({
        verify: function () { verified = true }
      })
      let calls = 0
      let incoming
      let listenersBeforeRead
      let error
      let closed = false
      let client
      let timer
      let complete
      const completed = new Promise(function (resolve, reject) {
        complete = resolve
        timer = setTimeout(function () {
          reject(new Error('Timed out waiting for middleware after request abort'))
        }, 1000)
      })
      const server = createServer(function (req, res) {
        incoming = req
        listenersBeforeRead = req.listeners('close')
        req.once('close', function () {
          closed = true
          if (calls) complete()
        })
        // Wait for the server to receive an incomplete compressed frame.
        req.once('data', function () { client.destroy() })
        jsonParser(req, res, function (err) {
          calls++
          error = err
          if (closed) complete()
        })
      })

      try {
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')

        const body = zlib.gzipSync(Buffer.from('{"user":"tobi"}'))
        client = http.request({
          host: '127.0.0.1',
          port: server.address().port,
          method: 'POST',
          agent: false,
          headers: {
            'Content-Type': 'application/json',
            'Content-Encoding': 'gzip',
            'Content-Length': body.length
          }
        })
        // Closing before a response produces an expected ECONNRESET.
        client.on('error', function () {})
        client.write(body.subarray(0, Math.floor(body.length / 2)))

        await completed
        await new Promise(function (resolve) { setImmediate(resolve) })

        assert.strictEqual(verified, false)
        assert.strictEqual(calls, 1)
        assert.strictEqual(error.status, 400)
        assert.strictEqual(error.type, 'request.aborted')
        assert.strictEqual(error.code, 'ECONNABORTED')
        assert.strictEqual(incoming.destroyed, true)
        assert.strictEqual(incoming.complete, false)
        assert.strictEqual(incoming.body, undefined)
        assert.deepStrictEqual(incoming.listeners('close'), listenersBeforeRead)
      } finally {
        clearTimeout(timer)
        if (client) client.destroy()
        await new Promise(function (resolve) { server.close(resolve) })
      }
    })

    it('should remove the close listener after successful decompression', async function () {
      const jsonParser = bodyParser.json()
      let incoming
      let listenersBeforeRead
      let calls = 0
      const server = createServer(function (req, res, next) {
        incoming = req
        listenersBeforeRead = req.listeners('close')
        jsonParser(req, res, function (err) {
          calls++
          next(err)
        })
      })

      const test = request(server).post('/')
      test.set('Content-Type', 'application/json')
      test.set('Content-Encoding', 'gzip')
      test.write(zlib.gzipSync(Buffer.from('{"user":"tobi"}')))
      await test.expect(200, '{"user":"tobi"}')
      await new Promise(function (resolve) { setImmediate(resolve) })

      assert.deepStrictEqual(incoming.listeners('close'), listenersBeforeRead)
      assert.strictEqual(incoming.complete, true)
      assert.strictEqual(calls, 1)
    })

    it('should remove the close listener after a decompression error', async function () {
      const jsonParser = bodyParser.json()
      let incoming
      let error
      let listenersBeforeRead
      let calls = 0
      const server = createServer(function (req, res, next) {
        incoming = req
        listenersBeforeRead = req.listeners('close')
        jsonParser(req, res, function (err) {
          calls++
          error = err
          next(err)
        })
      })

      const test = request(server).post('/')
      test.set('Content-Type', 'application/json')
      test.set('Content-Encoding', 'gzip')
      test.write(Buffer.alloc(16, 0xff))
      await test.expect(400)
      await new Promise(function (resolve) { setImmediate(resolve) })

      assert.deepStrictEqual(incoming.listeners('close'), listenersBeforeRead)
      assert.strictEqual(incoming.complete, true)
      assert.strictEqual(incoming.body, undefined)
      assert.strictEqual(error.code, 'Z_DATA_ERROR')
      assert.strictEqual(calls, 1)
    })

    it('should preserve existing close listeners after decompression', async function () {
      const jsonParser = bodyParser.json()
      let incoming
      let listenersBeforeRead
      let calls = 0
      let closes = 0
      function onClose () { closes++ }
      const server = createServer(function (req, res, next) {
        incoming = req
        req.on('close', onClose)
        listenersBeforeRead = req.listeners('close')
        jsonParser(req, res, function (err) {
          calls++
          next(err)
        })
      })

      const test = request(server).post('/')
      test.set('Content-Type', 'application/json')
      test.set('Content-Encoding', 'gzip')
      test.write(zlib.gzipSync(Buffer.from('{"user":"tobi"}')))
      await test.expect(200, '{"user":"tobi"}')
      await new Promise(function (resolve) { setImmediate(resolve) })

      assert.deepStrictEqual(incoming.listeners('close'), listenersBeforeRead)
      assert.strictEqual(closes, 1)
      assert.strictEqual(calls, 1)
    })

    it('should not call back again when the request closes early after decoding', async function () {
      const jsonParser = bodyParser.json()
      const body = Buffer.concat([
        zlib.deflateSync(Buffer.from('{"user":"tobi"}')),
        Buffer.from([0x00])
      ])
      let incoming
      let listenersBeforeRead
      let completeAtParse
      let error
      let calls = 0
      let closes = 0
      let client
      let timer
      let complete
      function onClose () { closes++ }
      const completed = new Promise(function (resolve, reject) {
        complete = resolve
        timer = setTimeout(function () {
          reject(new Error('Timed out waiting for request abort after decoding'))
        }, 1000)
      })
      const server = createServer(function (req, res) {
        incoming = req
        req.on('close', onClose)
        listenersBeforeRead = req.listeners('close')
        req.once('close', function () { complete() })
        jsonParser(req, res, function (err) {
          calls++
          error = err
          completeAtParse = req.complete
          // Disconnect after decoding, leaving the HTTP body incomplete.
          if (calls === 1) client.destroy()
        })
      })

      try {
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')

        client = http.request({
          host: '127.0.0.1',
          port: server.address().port,
          method: 'POST',
          agent: false,
          headers: {
            'Content-Type': 'application/json',
            'Content-Encoding': 'deflate',
            'Content-Length': body.length + 1024
          }
        })
        // Closing before a response produces an expected ECONNRESET.
        client.on('error', function () {})
        client.write(body)

        await completed
        await new Promise(function (resolve) { setImmediate(resolve) })

        assert.strictEqual(calls, 1)
        assert.strictEqual(error, undefined)
        assert.strictEqual(completeAtParse, false)
        assert.strictEqual(incoming.destroyed, true)
        assert.strictEqual(incoming.complete, false)
        assert.deepStrictEqual(incoming.body, { user: 'tobi' })
        assert.strictEqual(closes, 1)
        assert.deepStrictEqual(incoming.listeners('close'), listenersBeforeRead)
      } finally {
        clearTimeout(timer)
        if (client) client.destroy()
        await new Promise(function (resolve) { server.close(resolve) })
      }
    })

    it('should support deflate encoding', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'deflate')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('789cab56ca4bcc4d55b2527ab16e97522d00274505ac', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should support brotli encoding', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'br')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('8b06807b226e616d65223a22e8aeba227d03', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    zstandardit('should support zstandard encoding', function (done) {
      const server = createServer({ limit: '1kb' })
      const test = request(server).post('/')
      test.set('Content-Encoding', 'zstd')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('28b52ffd200e7100007b226e616d65223a22e8aeba227d', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    nozstandardit('should throw 415 if there\'s no zstandard support', function (done) {
      const server = createServer({ limit: '1kb' })
      const test = request(server).post('/')
      test.set('Content-Encoding', 'zstd')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('28b52ffd200e7100007b226e616d65223a22e8aeba227d', 'hex'))
      test.expect(415, '[encoding.unsupported] unsupported content encoding "zstd"', done)
    })

    it('should be case-insensitive', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'GZIP')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000', 'hex'))
      test.expect(200, '{"name":"论"}', done)
    })

    it('should 415 on unknown encoding', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'nulls')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('000000000000', 'hex'))
      test.expect(415, '[encoding.unsupported] unsupported content encoding "nulls"', done)
    })

    it('should 400 on malformed encoding', function (done) {
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'gzip')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('1f8b080000000000000bab56cc4d55b2527ab16e97522d00515be1cc0e000000', 'hex'))
      test.expect(400, done)
    })

    it('should 413 when inflated value exceeds limit', function (done) {
      // gzip'd data exceeds 1kb, but deflated below 1kb
      const test = request(this.server).post('/')
      test.set('Content-Encoding', 'gzip')
      test.set('Content-Type', 'application/json')
      test.write(Buffer.from('1f8b080000000000000bedc1010d000000c2a0f74f6d0f071400000000000000', 'hex'))
      test.write(Buffer.from('0000000000000000000000000000000000000000000000000000000000000000', 'hex'))
      test.write(Buffer.from('0000000000000000004f0625b3b71650c30000', 'hex'))
      test.expect(413, done)
    })
  })

  describe('with errorInterceptor option', function () {
    // https://github.com/expressjs/body-parser/issues/658
    it('should transform parser errors through the interceptor', function (done) {
      request(createServer({
        errorInterceptor: (err, req, res) => {
          assert.strictEqual(req.method, 'POST')
          assert.ok(res && typeof res.setHeader === 'function')
          assert.strictEqual(err.type, 'entity.parse.failed')
          assert.strictEqual(err.status, 400)
          err.cd = 42001
          err.logLevel = 'warn'
          return err
        }
      }))
        .post('/')
        .set('Content-Type', 'application/json')
        .set('X-Error-Property', 'cd')
        .send('{:')
        .expect(400, '42001', done)
    })

    it('should allow replacing the error before the error handler', function (done) {
      request(createServer({
        errorInterceptor: (err) => {
          assert.strictEqual(err.type, 'entity.parse.failed')
          const error = new Error('malformed JSON payload')
          error.status = 422
          error.type = 'app.json_parse_failed'
          return error
        }
      }))
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{"user":')
        .expect(422, '[app.json_parse_failed] malformed JSON payload', done)
    })

    it('should forward the original error when the interceptor returns undefined', function (done) {
      request(createServer({ errorInterceptor: () => {} }))
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{:')
        .expect(400, '[entity.parse.failed] ' + parseError('{:'), done)
    })

    it('should attach an interceptor throw to the original error and keep forwarding', function (done) {
      request(createServer({
        errorInterceptor: () => { throw new Error('interceptor boom') }
      }))
        .post('/')
        .set('Content-Type', 'application/json')
        .set('X-Error-Property', 'errorInterceptorError')
        .send('{:')
        .expect(400, /Error: interceptor boom/, done)
    })

    it('should reject a non-Error return value from the interceptor', function (done) {
      request(createServer({ errorInterceptor: () => 'not an error' }))
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{:')
        .expect(500, /^\[error\.interceptor\.invalidResult\] errorInterceptor must return an Error or undefined, got string/, done)
    })

    it('should not intercept successful requests', function (done) {
      let called = false
      request(createServer({
        errorInterceptor: (err, req, res) => {
          called = true
          return err
        }
      }))
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{"user":"tobi"}')
        .expect(200, '{"user":"tobi"}')
        .end(function (err) {
          if (err) return done(err)

          assert.strictEqual(called, false)
          done()
        })
    })

    it('should reject a non-function errorInterceptor at middleware creation', function () {
      assert.throws(() => {
        json({ errorInterceptor: 'not a function' })
      }, /option errorInterceptor must be a function/)
    })
  })
})

function createServer (opts) {
  const _bodyParser = typeof opts !== 'function'
    ? bodyParser.json(opts)
    : opts

  return http.createServer(function (req, res) {
    _bodyParser(req, res, function (err) {
      if (err) {
        res.statusCode = err.status || 500
        res.end(req.headers['x-error-property']
          ? String(err[req.headers['x-error-property']])
          : ('[' + err.type + '] ' + err.message))
      } else {
        res.statusCode = 200
        res.end(JSON.stringify(req.body) || typeof req.body)
      }
    })
  })
}

function parseError (str) {
  try {
    JSON.parse(str); throw new SyntaxError('strict violation')
  } catch (e) {
    return e.message
  }
}

function shouldContainInBody (str) {
  return function (res) {
    assert.ok(res.text.indexOf(str) !== -1,
      'expected \'' + res.text + '\' to contain \'' + str + '\'')
  }
}
