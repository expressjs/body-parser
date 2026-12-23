'use strict'

const { describe, it } = require('mocha')
const assert = require('node:assert')
const { once } = require('node:events')
const http = require('node:http')
const { setImmediate } = require('node:timers/promises')
const zlib = require('node:zlib')
const request = require('supertest')
const bodyParser = require('..')
const { parsers, createServer } = require('./shared/fixtures')

describe('request lifecycle', function () {
  for (const { name, type, payload, expected } of parsers) {
    describe('bodyParser.' + name + '()', function () {
      for (const withVerify of [false, true]) {
        const title = 'should handle an aborted compressed request' + (withVerify ? ' with verify' : '')
        it(title, async function () {
          let verified = false
          const verify = function () { verified = true }
          const parser = bodyParser[name](withVerify ? { verify } : undefined)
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
          const server = http.createServer(function (req, res) {
            incoming = req
            listenersBeforeRead = req.listeners('close')
            req.once('close', function () {
              closed = true
              if (calls) complete()
            })
            // Wait for the server to receive an incomplete compressed frame.
            req.once('data', function () { client.destroy() })
            parser(req, res, function (err) {
              calls++
              error = err
              if (closed) complete()
            })
          })

          try {
            server.listen(0, '127.0.0.1')
            await once(server, 'listening')

            const body = zlib.gzipSync(payload)
            client = http.request({
              host: '127.0.0.1',
              port: server.address().port,
              method: 'POST',
              agent: false,
              headers: {
                'Content-Type': type,
                'Content-Encoding': 'gzip',
                'Content-Length': body.length
              }
            })
            // Closing before a response produces an expected ECONNRESET.
            client.on('error', function () {})
            client.write(body.subarray(0, Math.floor(body.length / 2)))

            await completed
            await setImmediate()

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
      }

      for (const existingListener of [false, true]) {
        const title = existingListener
          ? 'should preserve existing close listeners after decompression'
          : 'should remove the close listener after successful decompression'
        it(title, async function () {
          const parser = bodyParser[name]()
          let incoming
          let listenersBeforeRead
          let calls = 0
          let closes = 0
          function onClose () { closes++ }
          const server = createServer(function (req, res, next) {
            incoming = req
            if (existingListener) req.on('close', onClose)
            listenersBeforeRead = req.listeners('close')
            parser(req, res, function (err) {
              calls++
              next(err)
            })
          })

          const test = request(server).post('/')
          test.set('Content-Type', type)
          test.set('Content-Encoding', 'gzip')
          test.write(zlib.gzipSync(payload))
          await test.expect(200)
          await setImmediate()

          assert.deepStrictEqual(incoming.listeners('close'), listenersBeforeRead)
          assert.deepStrictEqual(incoming.body, expected)
          assert.strictEqual(incoming.complete, true)
          assert.strictEqual(closes, existingListener ? 1 : 0)
          assert.strictEqual(calls, 1)
        })
      }

      it('should not call back again when the request closes early after decoding', async function () {
        const parser = bodyParser[name]()
        const body = Buffer.concat([
          zlib.deflateSync(payload),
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
        const server = http.createServer(function (req, res) {
          incoming = req
          req.on('close', onClose)
          listenersBeforeRead = req.listeners('close')
          req.once('close', function () { complete() })
          parser(req, res, function (err) {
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
              'Content-Type': type,
              'Content-Encoding': 'deflate',
              'Content-Length': body.length + 1024
            }
          })
          // Closing before a response produces an expected ECONNRESET.
          client.on('error', function () {})
          client.write(body)

          await completed
          await setImmediate()

          assert.strictEqual(calls, 1)
          assert.strictEqual(error, undefined)
          assert.strictEqual(completeAtParse, false)
          assert.strictEqual(incoming.destroyed, true)
          assert.strictEqual(incoming.complete, false)
          assert.deepStrictEqual(incoming.body, expected)
          assert.strictEqual(closes, 1)
          assert.deepStrictEqual(incoming.listeners('close'), listenersBeforeRead)
        } finally {
          clearTimeout(timer)
          if (client) client.destroy()
          await new Promise(function (resolve) { server.close(resolve) })
        }
      })
    })
  }
})
