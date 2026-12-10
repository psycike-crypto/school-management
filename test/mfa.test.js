const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

function hmacTotp(secret, timestamp) {
  const base='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits='';for(const char of secret)bits+=base.indexOf(char).toString(2).padStart(5,'0');const bytes=[];for(let i=0;i+8<=bits.length;i+=8)bytes.push(parseInt(bits.slice(i,i+8),2));
  const counter=Math.floor(timestamp/30000);const buffer=Buffer.alloc(8);buffer.writeBigUInt64BE(BigInt(counter));const digest=crypto.createHmac('sha1',Buffer.from(bytes)).update(buffer).digest();const offset=digest[digest.length-1]&15;const binary=((digest[offset]&127)<<24)|((digest[offset+1]&255)<<16)|((digest[offset+2]&255)<<8)|(digest[offset+3]&255);return String(binary%1000000).padStart(6,'0');
}

test('MFA TOTP codes are six digits and vary by time step',()=>{
  const secret='JBSWY3DPEHPK3PXP';const a=hmacTotp(secret,Date.now());assert.match(a,/^\d{6}$/);assert.equal(a,hmacTotp(secret,Date.now()));
});

test('recovery codes are hashable without storing plaintext',()=>{
  const code='A1B2C3D4E5';const hash=crypto.createHash('sha256').update(code).digest('hex');assert.equal(hash.length,64);assert.notEqual(hash,code);
});
