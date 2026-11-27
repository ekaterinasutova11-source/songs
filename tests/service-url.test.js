import test from 'node:test';import assert from 'node:assert/strict';
import {serviceEndpoint,sameOriginServiceUrl} from '../service-url.js';
test('owned site uses its HTTPS API while legacy and local clients keep the IP endpoint',()=>{
  assert.equal(serviceEndpoint('https://sadzvuka.ru'),'https://sadzvuka.ru/api');
  for(const origin of [undefined,'http://localhost:8080','https://foreign.example','http://sadzvuka.ru','https://sadzvuka.ru:444','https://evil@sadzvuka.ru'])assert.equal(serviceEndpoint(origin),'https://135.106.183.211/api');
});
test('signed media, upload and rendered links retain exact token query on domain',()=>{
  for(const path of ['media','rendered','upload']){
    const suffix=`/${path}?token=a%2Fb.C%3D&x=1+2`;
    assert.equal(sameOriginServiceUrl('https://135.106.183.211'+suffix,'https://sadzvuka.ru'),'https://sadzvuka.ru'+suffix);
    assert.equal(sameOriginServiceUrl('https://sadzvuka.ru'+suffix,'https://135.106.183.211'),'https://135.106.183.211'+suffix);
  }
  assert.equal(sameOriginServiceUrl('https://135.106.183.211\\media?token=x','https://sadzvuka.ru'),'https://sadzvuka.ru/media?token=x');
});
test('never turns foreign, insecure, credentialed or unrelated URLs into trusted signed routes',()=>{
  for(const value of ['https://foreign.example/media?token=x','http://135.106.183.211/media?token=x','https://sadzvuka.ru.evil/media?token=x','https://sadzvuka.ru:8443/upload?token=x','https://evil@sadzvuka.ru/media?token=x','https://sadzvuka.ru/other?token=x','blob:https://sadzvuka.ru/example'])assert.equal(sameOriginServiceUrl(value,'https://sadzvuka.ru'),value);
  assert.equal(sameOriginServiceUrl('https://135.106.183.211/media?token=x','https://foreign.example'),'https://135.106.183.211/media?token=x');
});
