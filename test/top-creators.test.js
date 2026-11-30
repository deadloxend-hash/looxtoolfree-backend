import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
const source=fs.readFileSync(new URL('../cloudflare/loox-profile-api.js',import.meta.url),'utf8');
const {topCreators,default:worker}=await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {topCreators};').toString('base64'));
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function fixture(){
 const sql=new DatabaseSync(':memory:');sql.exec(`CREATE TABLE profiles(user_id TEXT PRIMARY KEY,username TEXT,display_name TEXT,is_private INTEGER,avatar_path TEXT,avatar_key TEXT);CREATE TABLE posts(id TEXT PRIMARY KEY,creator_id TEXT,status TEXT,visible INTEGER,created_at TEXT);CREATE TABLE follows(follower_id TEXT,creator_id TEXT);CREATE TABLE account_lifecycle(user_id TEXT);`);
 const db={prepare(query){return {bind(...args){return {async all(){return {results:sql.prepare(query).all(...args)};},async first(){return sql.prepare(query).get(...args);}};}};}};
 let seq=0;const date=new Date(),start=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1)),end=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1));
 const profile=(n,privateFlag=0)=>sql.prepare('INSERT INTO profiles VALUES(?,?,?,?,?,?)').run(id(n),'creator_'+n,'Creator '+n,privateFlag,null,n===1?'private-storage-key':null);
 const post=(n,{at=new Date(start.getTime()+3600000).toISOString(),status='approved',visible=1}={})=>sql.prepare('INSERT INTO posts VALUES(?,?,?,?,?)').run(String(++seq),id(n),status,visible,at);
 return {sql,db,profile,post,start,end,close:()=>sql.close()};
}
test('monthly ranking excludes private, hidden, unapproved, out-of-month and deleting creators',async()=>{
 const f=fixture();try{
 for(let n=1;n<=6;n++)f.profile(n,n===3?1:0);
 f.post(1);f.post(1,{at:f.start.toISOString().replace('T',' ').replace('.000Z','')});f.post(2);
 for(const n of [3,6])for(let i=0;i<10;i++)f.post(n);
 f.post(4,{status:'pending'});f.post(4,{visible:0});f.post(5,{at:new Date(f.start.getTime()-1).toISOString()});f.post(5,{at:f.end.toISOString()});
 f.sql.prepare('INSERT INTO account_lifecycle VALUES(?)').run(id(6));f.sql.prepare('INSERT INTO follows VALUES(?,?)').run(id(9),id(1));
 const result=await topCreators(f.db,new URL('https://test/v1/top-creators'),{id:id(9)});
 assert.deepEqual(result.items.map(r=>[r.user_id,r.monthly_creations]),[[id(1),2],[id(2),1]]);
 assert.equal(result.items[0].followed,true);assert.equal(result.items[0].has_avatar,true);
 assert.equal(result.has_more,false);assert.equal(result.period_start,f.start.toISOString());assert.equal(result.period_end,f.end.toISOString());
 for(const r of result.items)assert.deepEqual(Object.keys(r).sort(),['display_name','followed','has_avatar','monthly_creations','rank','user_id','username'].sort());
 }finally{f.close();}
});
test('ties paginate deterministically without duplicate creators and invalid offsets are rejected',async()=>{
 const f=fixture();try{
 for(let n=1;n<=23;n++){f.profile(n);f.post(n);}
 const first=await topCreators(f.db,new URL('https://test/v1/top-creators'),null);
 const second=await topCreators(f.db,new URL('https://test/v1/top-creators?offset=20'),null);
 assert.equal(first.items.length,20);assert.equal(first.has_more,true);assert.equal(second.items.length,3);assert.equal(second.items[0].rank,21);assert.equal(second.has_more,false);
 assert.equal(new Set([...first.items,...second.items].map(r=>r.user_id)).size,23);
 for(const offset of ['-1','1.5','NaN','10001',"0 OR 1=1"])await assert.rejects(topCreators(f.db,new URL('https://test/v1/top-creators?offset='+encodeURIComponent(offset)),null),e=>e.status===400);
 }finally{f.close();}
});
test('public endpoint preserves CORS, authentication boundaries and safe payloads',async()=>{
 const f=fixture();try{f.profile(1);f.post(1);
 const env={DB:f.db};const response=await worker.fetch(new Request('https://test/v1/top-creators',{headers:{Origin:'https://deadloxend-hash.github.io'}}),env);
 assert.equal(response.status,200);assert.equal(response.headers.get('Access-Control-Allow-Origin'),'https://deadloxend-hash.github.io');assert.equal((await response.json()).items.length,1);
 assert.equal((await worker.fetch(new Request('https://test/v1/top-creators',{headers:{Origin:'https://attacker.example'}}),env)).status,403);
 assert.equal((await worker.fetch(new Request('https://test/v1/top-creators',{headers:{Authorization:'Bearer invalid'}}),env)).status,401);
 assert.equal((await worker.fetch(new Request('https://test/v1/top-creators',{method:'POST'}),env)).status,401);
 }finally{f.close();}
});
