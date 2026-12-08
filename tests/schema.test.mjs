import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSupabaseFixture} from './fixtures/supabase.cjs';
test('schema runs on PostgreSQL, protects content from anonymous access and constrains data',async()=>{
 const fixture=await createSupabaseFixture();const db=fixture.db;
 try{
  assert.equal((await db.query('select count(*)::int as count from siji_posts')).rows[0].count,5);
  const rls=(await db.query("select relname,relrowsecurity from pg_class where relname in ('siji_posts','siji_profile')")).rows;
  assert.equal(rls.length,2);assert.ok(rls.every(row=>row.relrowsecurity));
  await db.exec('set role anon');
  await assert.rejects(db.query('select * from siji_posts'),/permission denied/);
  await db.exec('reset role; set role service_role');
  assert.equal((await db.query('select count(*)::int as count from siji_posts')).rows[0].count,5);
  await db.exec('reset role');
  await assert.rejects(db.query("insert into siji_posts(slug,title,published_on,markdown) values('../bad','title',current_date,'x')"),/check constraint/);
  await assert.rejects(db.query("insert into siji_profile(id,title,markdown,html) values(2,'title','x','x')"),/check constraint/);
  const buckets=(await db.query('select id,public,file_size_limit from storage.buckets order by id')).rows;
  assert.deepEqual(buckets.map(row=>[row.id,row.public,Number(row.file_size_limit)]),[['siji-blog-media',true,20971520],['siji-markdown-staging',false,33554432]]);
 }finally{await fixture.close();}
});

test('login limiter is atomic, expires and is callable only by the service role',async()=>{
 const fixture=await createSupabaseFixture();const db=fixture.db;
 try{
  const check=async key=>(await db.query('select public.siji_check_login_limit($1) as allowed',[key])).rows[0].allowed;
  await db.exec('set role anon');await assert.rejects(check('key'),/permission denied/);await db.exec('reset role;set role service_role');
  for(let i=0;i<10;i++)assert.equal(await check('key'),true);
  assert.equal(await check('key'),false);assert.equal(await check('another-key'),true);
  await db.exec('reset role');await db.query("update siji_login_limits set window_start=now()-interval '11 minutes' where key='key'");
  assert.equal(await check('key'),true);
 }finally{await fixture.close();}
});
