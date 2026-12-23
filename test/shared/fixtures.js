'use strict'

const http = require('node:http')

const parsers = [
  {
    name: 'json',
    type: 'application/json',
    limit: '1kb',
    encodingPayload: '{"name":"论"}',
    expectedDecoded: { name: '论' },
    payload: '{"user":"tobi"}',
    expected: { user: 'tobi' }
  },
  {
    name: 'raw',
    type: 'application/octet-stream',
    limit: '10kb',
    encodingPayload: 'name=论',
    expectedDecoded: Buffer.from('name=论'),
    payload: 'the user is tobi',
    expected: Buffer.from('the user is tobi')
  },
  {
    name: 'text',
    type: 'text/plain',
    limit: '10kb',
    encodingPayload: 'name is 论',
    expectedDecoded: 'name is 论',
    payload: 'user is tobi',
    expected: 'user is tobi'
  },
  {
    name: 'urlencoded',
    type: 'application/x-www-form-urlencoded',
    limit: '10kb',
    encodingPayload: 'name=论',
    expectedDecoded: { name: '论' },
    payload: 'user=tobi',
    expected: { user: 'tobi' }
  }
]

function createServer (middleware) {
  return http.createServer(function (req, res) {
    middleware(req, res, function (err) {
      if (err) res.statusCode = err.status || 500
      res.end()
    })
  })
}

module.exports = { parsers, createServer }
