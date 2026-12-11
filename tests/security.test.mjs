import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession, verifySession, verifyPassword, isSameOrigin } from '../lib/auth.mjs';
import { validateUpload, validatePublish, safeFilename } from '../lib/validation.mjs';
test('session signatures reject tampering, expired sessions and password rotation', () => {
 const token = createSession('a-long-admin-password', 1000);
 assert.equal(verifySession(token, 'a-long-admin-password', 1001), true);
 assert.equal(verifySession(token + 'x', 'a-long-admin-password', 1001), false);
 assert.equal(verifySession(token, 'different-password', 1001), false);
 assert.equal(verifySession(token, 'a-long-admin-password', 1000 + 8 * 3600), false);
 assert.equal(verifySession('', '', 1001), false);
});
test('password checks fail closed and compare exact values', () => {
 assert.equal(verifyPassword('secret', 'secret'), true);
 assert.equal(verifyPassword('secret', 'wrong'), false);
 assert.equal(verifyPassword('', ''), false);
});
test('writes require the same browser origin', () => {
 assert.equal(isSameOrigin(new Request('https://blog.example/api', { headers:{origin:'https://blog.example'} })), true);
 assert.equal(isSameOrigin(new Request('https://blog.example/api', { headers:{origin:'https://evil.example'} })), false);
 assert.equal(isSameOrigin(new Request('https://blog.example/api')), false);
});
test('uploads enforce markdown extension, valid size, target and UUIDs', () => {
 assert.equal(validateUpload({filename:'笔记.md',size:10,target:'articles'}).target, 'articles');
 for(const input of [{filename:'a.html',size:10,target:'articles'},{filename:'a.md',size:0,target:'articles'},{filename:'a.md',size:128*1024*1024+1,target:'articles'},{filename:'a.md',size:10,target:'other'}]) assert.throws(()=>validateUpload(input));
 assert.throws(()=>validatePublish({path:'../../secret',filename:'a.md',target:'articles'}));
 assert.doesNotMatch(safeFilename('a\r\nInjected: x.md'), /[\r\n]/);
});

test('same-origin requests accept Next.js internal host normalization',()=>{
 assert.equal(isSameOrigin(new Request('http://localhost:3000/api',{headers:{host:'127.0.0.1:3000',origin:'http://127.0.0.1:3000'}})),true);
 assert.equal(isSameOrigin(new Request('http://localhost:3000/api',{headers:{host:'blog.example',origin:'https://evil.example'}})),false);
});
