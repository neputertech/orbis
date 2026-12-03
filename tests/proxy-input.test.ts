import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProxyInput } from '../shared/proxy-input';

test('quick input recognizes provider formats and preserves credential punctuation', () => {
  assert.deepEqual(parseProxyInput('proxy.example:8080'), { protocol:'http',host:'proxy.example',port:8080,username:'',password:'' });
  assert.deepEqual(parseProxyInput('proxy.example:8080:alice:p@ss:word'), { protocol:'http',host:'proxy.example',port:8080,username:'alice',password:'p@ss:word' });
  assert.deepEqual(parseProxyInput('alice:p%40ss%3Aword@proxy.example:8080'), { protocol:'http',host:'proxy.example',port:8080,username:'alice',password:'p@ss:word' });
  assert.deepEqual(parseProxyInput('socks5://alice:p%40ss@proxy.example:1080'), { protocol:'socks5',host:'proxy.example',port:1080,username:'alice',password:'p@ss' });
  assert.equal(parseProxyInput('socks4://alice@proxy.example:1080').protocol,'socks4');
  assert.equal(parseProxyInput('HTTPS://proxy.example:443').port,443);
  assert.equal(parseProxyInput('HTTPS://proxy.example:443').protocol,'https');
  assert.equal(parseProxyInput('[2001:db8::1]:1080','socks5').host,'2001:db8::1');
  assert.equal(parseProxyInput('proxy.example:1080','socks5').protocol,'socks5');
});
test('quick input rejects unsupported schemes, missing or invalid ports and ambiguous input', () => {
  for (const input of ['ftp://host:22','proxy.example','http://host','host:0','host:65536','host:12.5','host:80\nother:90','http://user:%ZZ@host:80','http://host:80/path','http://host:80?query=1','host:80:user']) {
    assert.throws(() => parseProxyInput(input), Error, `Must reject ${input}`);
  }
});
