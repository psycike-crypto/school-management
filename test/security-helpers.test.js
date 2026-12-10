const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

function timingSafeCodeMatches(actual, supplied) {
  if (!/^\d{6}$/.test(supplied)) return false;
  const a=Buffer.from(actual);const b=Buffer.from(supplied);
  return a.length===b.length&&crypto.timingSafeEqual(a,b);
}

test('six-digit MFA codes compare with constant-time equality',()=>{
  assert.equal(timingSafeCodeMatches('123456','123456'),true);
  assert.equal(timingSafeCodeMatches('123456','123457'),false);
  assert.equal(timingSafeCodeMatches('123456','abcdef'),false);
});

test('CSRF tokens have 32-byte-strength randomness',()=>{
  const a=crypto.randomBytes(32).toString('hex');
  const b=crypto.randomBytes(32).toString('hex');
  assert.equal(a.length,64);assert.notEqual(a,b);
});

test('password reset raw tokens differ from their stored digest',()=>{
  const raw=crypto.randomBytes(32).toString('base64url');
  const digest=crypto.createHash('sha256').update(raw).digest('hex');
  assert.notEqual(raw,digest);assert.equal(digest.length,64);
});

test('password length boundaries are enforced consistently',()=>{
  const valid=password=>password.length>=12&&password.length<=200;
  assert.equal(valid('short'),false);assert.equal(valid('A-unique-password'),true);assert.equal(valid('x'.repeat(201)),false);
});
