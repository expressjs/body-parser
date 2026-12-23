'use strict'

const { describe, it } = require('mocha')
const assert = require('node:assert')
const bodyParser = require('..')
const { parsers } = require('./shared/fixtures')

describe('parser options', function () {
  for (const { name } of parsers) {
    describe('bodyParser.' + name + '()', function () {
      it('should reject a non-function verify option', function () {
        assert.throws(() => bodyParser[name]({ verify: 'invalid' }), {
          constructor: TypeError,
          message: 'option verify must be function'
        })
      })

      it('should reject an invalid limit', function () {
        assert.throws(() => bodyParser[name]({ limit: 'invalid' }), {
          constructor: TypeError,
          message: 'option limit "invalid" is invalid'
        })
      })
    })
  }
})
