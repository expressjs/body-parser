'use strict'

const { describe, it } = require('mocha')
const assert = require('node:assert')
const zlib = require('node:zlib')
const request = require('supertest')
const bodyParser = require('..')
const { parsers, createServer } = require('./shared/fixtures')

// Fixed wire bytes let us check each Node decoder independently of its encoder.
const compressed = {
  '{"name":"论"}': {
    gzip: Buffer.from('1f8b080000000000000bab56ca4bcc4d55b2527ab16e97522d00515be1cc0e000000', 'hex'),
    deflate: Buffer.from('789cab56ca4bcc4d55b2527ab16e97522d00274505ac', 'hex'),
    br: Buffer.from('8b06807b226e616d65223a22e8aeba227d03', 'hex'),
    zstd: Buffer.from('28b52ffd200e7100007b226e616d65223a22e8aeba227d', 'hex')
  },
  'name=论': {
    gzip: Buffer.from('1f8b080000000000000bcb4bcc4db57db16e170099a4bad608000000', 'hex'),
    deflate: Buffer.from('789ccb4bcc4db57db16e17001068042f', 'hex'),
    br: Buffer.from('8b03806e616d653de8aeba03', 'hex'),
    zstd: Buffer.from('28b52ffd20084100006e616d653de8aeba', 'hex')
  },
  'name is 论': {
    gzip: Buffer.from('1f8b080000000000000bcb4bcc4d55c82c5678b16e170072b3e0200b000000', 'hex'),
    deflate: Buffer.from('789ccb4bcc4d55c82c5678b16e17001a6f050e', 'hex'),
    br: Buffer.from('0b05806e616d6520697320e8aeba03', 'hex'),
    zstd: Buffer.from('28b52ffd200b5900006e616d6520697320e8aeba', 'hex')
  }
}

describe('content encoding', function () {
  for (const { name, type, encodingPayload, expectedDecoded, limit } of parsers) {
    describe('bodyParser.' + name + '()', function () {
      const plain = Buffer.from(encodingPayload)
      const { gzip, deflate, br, zstd } = compressed[encodingPayload]
      const parser = bodyParser[name]({ limit })

      async function postEncoded (middleware, encoding, bytes, status) {
        let body
        let error
        const server = createServer(function (req, res, next) {
          middleware(req, res, function (err) {
            body = req.body
            error = err
            next(err)
          })
        })
        const test = request(server).post('/').set('Content-Type', type)
        if (encoding) test.set('Content-Encoding', encoding)
        test.write(bytes)
        await test.expect(status)
        return { body, error }
      }

      async function expectDecoded (middleware, encoding, bytes) {
        const { body } = await postEncoded(middleware, encoding, bytes, 200)
        assert.deepStrictEqual(body, expectedDecoded)
      }

      async function expectUnsupported (middleware, encoding, bytes, message) {
        const { error } = await postEncoded(middleware, encoding, bytes, 415)
        assert.ok(error instanceof Error)
        assert.strictEqual(error.type, 'encoding.unsupported')
        assert.strictEqual(error.message, message)
      }

      for (const [title, encoding, bytes] of [
        ['parses without Content-Encoding', undefined, plain],
        ['supports identity', 'identity', plain],
        ['supports gzip', 'gzip', gzip],
        ['supports deflate', 'deflate', deflate],
        ['supports Brotli', 'br', br],
        ['matches encoding case-insensitively', 'GZIP', gzip]
      ]) {
        it(title, async function () {
          await expectDecoded(parser, encoding, bytes)
        })
      }

      const hasZstandard = 'createZstdDecompress' in zlib
      const supported = hasZstandard ? it : it.skip
      const unsupported = hasZstandard ? it.skip : it

      supported('supports Zstandard', async function () {
        await expectDecoded(bodyParser[name]({ limit }), 'zstd', zstd)
      })

      unsupported('rejects Zstandard when unavailable', async function () {
        await expectUnsupported(bodyParser[name]({ limit }), 'zstd', zstd, 'unsupported content encoding "zstd"')
      })

      it('rejects an unknown encoding', async function () {
        await expectUnsupported(parser, 'nulls', Buffer.alloc(6), 'unsupported content encoding "nulls"')
      })

      it('rejects gzip when inflate is false', async function () {
        await expectUnsupported(bodyParser[name]({ inflate: false }), 'gzip', gzip, 'content encoding unsupported')
      })

      it('accepts gzip when inflate is true', async function () {
        await expectDecoded(bodyParser[name]({ inflate: true }), 'gzip', gzip)
      })
    })
  }
})
