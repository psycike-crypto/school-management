const crypto = require('node:crypto');
const express = require('express');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function randomBase32(bytes = 20) {
  const value = crypto.randomBytes(bytes);
  let bits = '';
  for (const byte of value) bits += byte.toString(2).padStart(8, '0');
  let output = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) output += BASE32_ALPHABET[parseInt(bits.slice(i, i + 5), 2)];
  return output;
}

function base32Decode(input) {
  const cleaned = String(input).toUpper.replace(/=+$/,'').replace(/[^A-Z2-7]/g,'');
  let bits = '';
  for (const char of cleaned) bits += BASE32_ALPHABET.indexOf(char).toString(2).padStart(5,'0');
  const bytes=[];
  for (let i=0;i+8<=bits.length;i+=8) bytes.push(parseInt(bits.slice(i,i+8),2));
  return Buffer.from(bytes);
}

function totp(secret, timestamp=Date.now()) {
  const counter = Math.floor(timestamp / 30000);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1',base32Decode(secret)).update(buffer).digest();
  const offset = digest[digest.length-1] & 15;
  const binary = ((digest[offset]&0x7f)<<24)|((digest[offset+1]&0xff)<<16)|((digest[offset+2]&0xff)<<8)|(digest[offset+3]&0xff);
  return String(binary % 1000000).padStart(6,'0');
}

function timingSafeCodeMatches(actual, supplied) {
  if (!/^\d{6}$/.test(supplied)) return false;
  const actualBuffer=Buffer.from(actual);
  const suppliedBuffer=Buffer.from(supplied);
  return actualBuffer.length===suppliedBuffer.length && crypto.timingSafeEqual(actualBuffer,suppliedBuffer);
}

function deriveKey(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function encryptSecret(secret) {
  const master = process.env.SESSION_SECRET;
  if (!master || master.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters to protect MFA secrets');
  const iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv('aes-256-gcm',deriveKey(master),iv);
  const encrypted=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptSecret(packed) {
  const master = process.env.SESSION_SECRET;
  if (!master || master.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters to protect MFA secrets');
  const [ivText,tagText,encryptedText]=String(packed).split('.');
  if (!ivText||!tagText||!encryptedText) throw new Error('Invalid encrypted MFA secret');
  const decipher=crypto.createDecipheriv('aes-256-gcm',deriveKey(master),Buffer.from(ivText,'base64url'));
  decipher.setAuthTag(Buffer.from(tagText,'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encryptedText,'base64url')),decipher.final()]).toString('utf8');
}

module.exports=function mfaRoutes({db,requireAuth,audit}){
  const sql=db.db;
  sql.exec(`
    CREATE TABLE IF NOT EXISTS user_mfa (
      user_id INTEGER PRIMARY KEY,
      encrypted_secret TEXT NOT NULL,
      enabled INTEGER NOT NOT NULL DEFAULT 0,
      enabled_at TEXT,
      last_verified_step INTEGER,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      code_hash TEXT NOT NULL UNIQUE,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  const router=express.Router();

  router.get('/auth/mfa/status',requireAuth,(req,res)=>{
    const mfa=sql.prepare('SELECT enabled,enabled_at,last_verified_step FROM user_mfa WHERE user_id=?').get(req.session.user.id);
    res.json({enabled:mfa?.enabled===1,enabled_at:mfa?.enabled_at||null});
  });

  router.post('/auth/mfa/enroll',requireAuth,(req,res)=>{
    const secret=randomBase32(20);
    let enabled=sql.prepare('SELECT enabled FROM user_mfa WHERE user_id=?').get(req.session.user.id)?.enabled;
    if(enabled===1)return res.status(409).json({error:'MFA is already enabled.'});
    sql.prepare('INSERT INTO user_mfa(user_id,encrypted_secret,enabled) VALUES (?,?,0) ON CONFLICT(user_id) DO UPDATE SET encrypted_secret=excluded.encrypted_secret,enabled=0,enabled_at=NULL,last_verified_step=NULL')
      .run(req.session.user.id,encryptSecret(secret));
    sql.prepare('DELETE FROM mfa_recovery_codes WHERE user_id=?').run(req.session.user.id);
    const recovery=[];
    const insert=sql.prepare('INSERT INTO mfa_recovery_codes(user_id,code_hash) VALUES (?,?)');
    for(let i=0;i<10;i++){
      const code=crypto.randomBytes(5).toString('hex').slice(0,10).toUpperCase();
      recovery.push(code);
      insert.run(req.session.user.id,crypto.createHash('sha256').update(code).digest('hex'));
    }
    const issuer=encodeURIComponent(process.env.MFA_ISSUER||'VAATIA-NEXUS');
    const label=encodeURIComponent(req.session.user.email);
    audit(req,'auth.mfa_enrollment_started','user',req.session.user.id,'Authenticator enrollment started.');
    res.json({secret,otpauth_uri:`otpauth://totp/${issuer}:${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`,recovery_codes:recovery});
  });

  router.post('/auth/mfa/confirm',requireAuth,(req,res)=>{
    const code=String(req.body?.code||'').replace(/\s/g,'');
    const row=sql.prepare('SELECT encrypted_secret FROM user_mfa WHERE user_id=? AND enabled=0').get(req.session.user.id);
    if(!row)return res.status(400).json({error:'Start MFA enrollment first.'});
    const secret=decryptSecret(row.encrypted_secret);
    const step=Math.floor(Date.now()/30000);
    const valid=[-1,0,1].some(offset=>timingSafeCodeMatches(totp(secret,Date.now()+offset*30000),code));
    if(!valid)return res.status(400).json({error:'Invalid authenticator code.'});
    sql.prepare('UPDATE user_mfa SET enabled=1,enabled_at=strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\'),last_verified_step=? WHERE user_id=?').run(step,req.session.user.id);
    req.session.mfaVerified=true;
    req.session.mfaVerifiedAt=new Date().toISOString();
    audit(req,'auth.mfa_enabled','user',req.session.user.id,'Authenticator MFA enabled.');
    res.json({ok:true,enabled:true});
  });

  router.post('/auth/mfa/verify',requireAuth,(req,res)=>{
    const code=String(req.body?.code||'').replace(/[^A-Za-z0-9]/g,'').toUpperCase();
    const row=sql.prepare('SELECT encrypted_secret,last_verified_step FROM user_mfa WHERE user_id=? AND enabled=1').get(req.session.user.id);
    if(!row)return res.status(400).json({error:'MFA is not enabled for this account.'});

    let step=Math.floor(Date.now()/30000);
    let valid=false;
    const secret=decryptSecret(row.encrypted_secret);
    for(const offset of [-1,0,1]){
      const candidateStep=step+offset;
      if(candidateStep===row.last_verified_step)continue;
      if(timingSafeCodeMatches(totp(secret,Date.now()+offset*30000),code)){valid=true;step=candidateStep;break;}
    }

    if(!valid&&/^\w{10}$/.test(code)){
      const hash=crypto.createHash('sha256').update(code).digest('hex');
      const recovery=sql.prepare('SELECT id FROM mfa_recovery_codes WHERE user_id=? AND code_hash=? AND used_at IS NULL').get(req.session.user.id,hash);
      if(recovery){valid=true;sql.prepare("UPDATE mfa_recovery_codes SET used_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(recovery.id);}
    }

    if(!valid){audit(req,'auth.mfa_failed','user',req.session.user.id,'Invalid MFA verification.');return res.status(401).json({error:'Invalid MFA code.'});}
    sql.prepare('UPDATE user_mfa SET last_verified_step=? WHERE user_id=?').run(step,req.session.user.id);
    req.session.mfaVerified=true;
    req.session.mfaVerifiedAt=new Date().toISOString();
    audit(req,'auth.mfa_verified','user',req.session.user.id,'MFA verification succeeded.');
    res.json({ok:true,user:req.session.user});
  });

  router.post('/auth/mfa/disable',requireAuth,(req,res)=>{
    if(!req.session.mfaVerified)return res.status(403).json({error:'Verify MFA before disabling it.'});
    sql.prepare('DELETE FROM mfa_recovery_codes WHERE user_id=?').run(req.session.user.id);
    sql.prepare('DELETE FROM user_mfa WHERE user_id=?').run(req.session.user.id);
    req.session.mfaVerified=false;
    audit(req,'auth.mfa_disabled','user',req.session.user.id,'MFA disabled.');
    res.json({ok:true,enabled:false});
  });

  return router;
};
