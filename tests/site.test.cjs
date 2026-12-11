const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {createServer}=require('node:net');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
const {createSupabaseFixture}=require('./fixtures/supabase.cjs');
let fixture,server,browser,base,logs='';
const password='local-test-password-2026';
async function freePort(){const probe=createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));return port;}
before(async()=>{
 fixture=await createSupabaseFixture();const port=await freePort();base='http://127.0.0.1:'+port;
 server=spawn(process.execPath,[path.resolve('node_modules/next/dist/bin/next'),'start','--hostname','127.0.0.1','--port',String(port)],{
  cwd:path.resolve(__dirname,'..'),env:{...process.env,NEXT_TELEMETRY_DISABLED:'1',NEXT_PUBLIC_SUPABASE_URL:fixture.url,SUPABASE_SERVICE_ROLE_KEY:'fixture-service-key',ADMIN_PASSWORD:password},stdio:['ignore','pipe','pipe'],
 });
 for(const stream of [server.stdout,server.stderr])stream.on('data',chunk=>{logs=(logs+chunk).slice(-20000);});
 let ready=false;
 for(let i=0;i<120;i++){
  if(server.exitCode!==null)throw new Error('Next.js stopped: '+logs);
  try{if((await fetch(base)).ok){ready=true;break;}}catch{}
  await new Promise(resolve=>setTimeout(resolve,250));
 }
 if(!ready)throw new Error('Next.js did not become ready: '+logs);
 browser=await chromium.launch();
},{timeout:90000});
after(async()=>{await browser?.close();if(server?.exitCode===null){const exit=new Promise(resolve=>server.once('exit',resolve));server.kill();await exit;}await fixture?.close();});
async function login(page){await page.goto(base+'/admin');await page.getByLabel('后台密码').fill(password);await page.getByRole('button',{name:'进入',exact:true}).click();await page.getByRole('heading',{name:'内容管理',exact:true}).waitFor();}
async function request(page,url,data){return page.evaluate(async({url,data})=>{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});return {status:r.status,body:await r.json()};},{url,data});}

test('public pages retain template navigation, imagery and responsive layout',async()=>{
 const page=await browser.newPage({reducedMotion:'reduce'});const errors=[];page.on('pageerror',error=>errors.push(error.message));
 try{
  for(const width of [320,390,768,1440]){
   await page.setViewportSize({width,height:900});
   for(const url of ['/','/articles','/about','/articles/design-system']){
    const response=await page.goto(base+url);assert.equal(response.status(),200,url+' '+await response.text().then(t=>t.slice(0,100)));
    assert.match(await page.title(),/知世/);
    await page.getByRole('link',{name:'知世首页'}).waitFor();
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),url+' fits '+width+'px');
    await page.locator('a.skip-link').focus();await page.keyboard.press('Enter');
    assert.ok(await page.locator('main').evaluate(el=>el===document.activeElement));
    if(width<520){
     const toggle=page.getByRole('button',{name:'切换导航'});
     const navigation=page.getByRole('navigation',{name:'站点导航'});
     assert.equal(await navigation.evaluate(el=>getComputedStyle(el).maxHeight),'0px',url+' navigation starts closed');
     await toggle.click();
     assert.equal(await toggle.getAttribute('aria-expanded'),'true');
     await page.waitForFunction(()=>document.querySelector('#site-nav').getBoundingClientRect().height>50);
     assert.ok(await navigation.evaluate(el=>el.getBoundingClientRect().height>50),url+' menu expands');
     assert.ok(await page.getByRole('navigation',{name:'站点导航'}).getByRole('link',{name:'关于',exact:true}).isVisible());
     await page.keyboard.press('Escape');assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    }
   }
  }
  await page.goto(base+'/');assert.equal(await page.locator('.posts li').count(),5);
  await page.waitForFunction(()=>document.querySelector('.mast-art').naturalWidth>0);
  assert.equal(await page.locator('.painting').evaluate(el=>getComputedStyle(el).opacity),'1');
  await page.locator('.post-link').first().click();await page.getByRole('heading',{name:'设计系统的真正意义',exact:true}).waitFor();
  assert.equal(await page.locator('.article-content img').count(),1);assert.equal(await page.locator('.article-toc-list a').count(),2);
  const toc=page.locator('.article-toc-list a').last();await toc.click();assert.match(page.url(),/#section-2-/);
  await page.goto(base+'/articles/missing-post');assert.equal((await page.request.get(base+'/articles/missing-post')).status(),404);
  assert.ok(await page.getByRole('heading',{name:'未能找到文章'}).isVisible());
  const old=await page.request.get(base+'/article.html?post=design-system',{maxRedirects:0});assert.equal(old.status(),308);assert.match(old.headers().location,/articles\/design-system/);
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});

test('admin authentication, direct upload, publish, download and update persist across page loads',async()=>{
 const context=await browser.newContext({reducedMotion:'reduce',viewport:{width:390,height:900}});const page=await context.newPage();
 try{
  assert.equal((await context.request.get(base+'/api/admin/inventory')).status(),401);
  assert.equal((await context.request.post(base+'/api/admin/uploads',{headers:{origin:base},data:{filename:'x.md',size:4,target:'articles'}})).status(),401);
  assert.equal((await context.request.post(base+'/api/admin/session',{headers:{origin:'https://evil.example'},data:{password}})).status(),403);
  await page.goto(base+'/about');await page.getByRole('button',{name:'Zhouc',exact:true}).click();
  const modal=page.getByRole('dialog',{name:'后台入口'});await modal.waitFor();
  await page.getByLabel('后台密码').fill('wrong');await page.getByRole('button',{name:'进入',exact:true}).click();await page.getByRole('alert').waitFor();
  await page.getByLabel('后台密码').fill(password);await page.getByRole('button',{name:'进入',exact:true}).click();await page.getByRole('heading',{name:'内容管理',exact:true}).waitFor();
  assert.equal(await page.locator('#post-records li').count(),5);
  const cookie=(await context.cookies()).find(item=>item.name==='zhishi_admin');assert.ok(cookie.httpOnly);assert.equal(cookie.sameSite,'Strict');
  await page.getByLabel('搜索文章').fill('设计');assert.equal(await page.locator('#post-records li').count(),1);await page.getByLabel('搜索文章').fill('');
  await page.getByRole('button',{name:'上传新文章'}).click();
  const source='---\ntitle: 测试上传笔记\ndate: 2026-12-08\n---\n\n# 测试上传笔记\n\n## 一段文字\n\n这是**新文章**。\n\n<script>window.bad=true</script>';
  await page.getByLabel('Markdown 文件').setInputFiles({name:'笔记.md',mimeType:'text/markdown',buffer:Buffer.from(source)});
  await page.getByRole('button',{name:'发布文章',exact:true}).click();await page.getByText('文章已发布',{exact:true}).waitFor();
  const view=page.getByRole('link',{name:'查看文章',exact:true});const href=await view.getAttribute('href');
  assert.equal(fixture.stats.writes,1);
  await view.click();await page.getByRole('heading',{name:'测试上传笔记',exact:true}).waitFor();assert.equal(await page.locator('.article-content strong').textContent(),'新文章');assert.equal(await page.evaluate(()=>window.bad),undefined);
  await page.goto(base+'/admin');const record=page.locator('#post-records li').filter({hasText:'测试上传笔记'});
  const download=await context.request.get(base+await record.getByRole('link',{name:'下载 .md'}).getAttribute('href'));assert.equal(download.status(),200);assert.match(await download.text(),/测试上传笔记/);
  await record.getByRole('button',{name:'更新',exact:true}).click();await page.getByLabel('Markdown 文件').setInputFiles({name:'更新.md',mimeType:'text/markdown',buffer:Buffer.from('# 更新后的笔记\n\n## 继续\n\n内容已更新。')});
  await page.getByRole('button',{name:'更新文章',exact:true}).click();await page.getByText('文章已更新',{exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'查看文章',exact:true}).getAttribute('href'),href);
  await page.getByRole('button',{name:'关于页面',exact:true}).click();await page.getByLabel('Markdown 文件').setInputFiles({name:'关于.md',mimeType:'text/markdown',buffer:Buffer.from('# 新的个人介绍\n\n这是**自我介绍**。')});
  await page.getByRole('button',{name:'更新介绍',exact:true}).click();await page.getByText('介绍已更新',{exact:true}).waitFor();await page.getByRole('link',{name:'查看介绍',exact:true}).click();
  await page.getByRole('heading',{name:'新的个人介绍',exact:true}).waitFor();assert.equal(await page.locator('.about-copy strong').textContent(),'自我介绍');
  await page.goto(base+'/admin');await page.getByRole('button',{name:'退出',exact:true}).click();await page.waitForURL('**/about');assert.equal((await context.request.get(base+'/api/admin/inventory')).status(),401);
 }finally{await context.close();}
});

test('archive and restore keep the Markdown and toggle visibility in public routes',async()=>{
 const context=await browser.newContext({viewport:{width:390,height:900}});
 const page=await context.newPage();
 try{
  await login(page);
  await page.getByLabel('搜索文章').fill('design-system');
  const row=page.locator('#post-records li');
  await row.getByRole('button',{name:'下架',exact:true}).click();
  await page.getByRole('button',{name:'确认下架'}).click();
  await page.getByText('文章已下架',{exact:true}).waitFor();
  const article='/articles/design-system';
  assert.equal((await context.request.get(base+article)).status(),404);
  for(const route of ['/','/articles','/sitemap.xml']){
   assert.ok(!(await (await context.request.get(base+route)).text()).includes(article),route);
  }
  await page.reload();
  await page.getByRole('button',{name:'发布状态',exact:true}).click();
  await page.getByRole('option',{name:'已下架',exact:true}).click();
  assert.equal(await row.count(),1);
  const markdown=await context.request.get(base+await row.getByRole('link',{name:'下载 .md'}).getAttribute('href'));
  assert.equal(markdown.status(),200);
  assert.match(await markdown.text(),/设计系统的真正意义/);
  await row.getByRole('button',{name:'恢复发布'}).click();
  await page.getByText('文章已恢复发布').waitFor();
  assert.equal((await context.request.get(base+article)).status(),200);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }finally{await context.close();}
});

test('stale edit conflicts and unavailable database never report successful publish',async()=>{
 const context=await browser.newContext();const page=await context.newPage();
 try{
  await login(page);
  const source='# 竞争更新\n\n这份更新会先写入。';const size=Buffer.byteLength(source);
  const a=await request(page,'/api/admin/uploads',{filename:'a.md',size,target:'articles',id:'design-system'});
  const b=await request(page,'/api/admin/uploads',{filename:'a.md',size,target:'articles',id:'design-system'});
  assert.equal(a.status,200);assert.equal(b.status,200);
  for(const value of [a,b])assert.ok((await fetch(value.body.signedUrl,{method:'PUT',body:source})).ok);
  const first=await request(page,'/api/admin/publish',{ticket:a.body.ticket});assert.equal(first.status,200,JSON.stringify(first));
  const second=await request(page,'/api/admin/publish',{ticket:b.body.ticket});assert.equal(second.status,409);
  assert.equal((await request(page,'/api/admin/publish',{ticket:a.body.ticket+'x'})).status,400);
  const draft=await request(page,'/api/admin/uploads',{filename:'retry.md',size,target:'articles'});await fetch(draft.body.signedUrl,{method:'PUT',body:source});
  fixture.setFailWrites(true);
  const failed=await request(page,'/api/admin/publish',{ticket:draft.body.ticket});assert.equal(failed.status,422);
  fixture.setFailWrites(false);
  const retry=await request(page,'/api/admin/publish',{ticket:draft.body.ticket});assert.equal(retry.status,200,JSON.stringify(retry));
  assert.equal((await request(page,'/api/admin/uploads',{filename:'wrong.html',size:1,target:'articles'})).status,400);
 }finally{fixture.setFailWrites(false);await context.close();}
});

test('login attempts are limited durably across independent browser contexts',async()=>{
 await fixture.db.exec('delete from zhishi_login_limits');
 for(let i=0;i<10;i++){
  const context=await browser.newContext();
  try{const response=await context.request.post(base+'/api/admin/session',{headers:{origin:base},data:{password:'wrong'}});assert.equal(response.status(),401);}finally{await context.close();}
 }
 const context=await browser.newContext();
 try{
  const response=await context.request.post(base+'/api/admin/session',{headers:{origin:base},data:{password}});
  assert.equal(response.status(),429);assert.equal(response.headers()['retry-after'],'600');
  await fixture.db.exec("update zhishi_login_limits set window_start=now()-interval '11 minutes'");
  const retry=await context.request.post(base+'/api/admin/session',{headers:{origin:base},data:{password}});assert.equal(retry.status(),200);
 }finally{await context.close();}
});

test('archive paginates persisted records and clamps out-of-range pages',async()=>{
 const context=await browser.newContext();const page=await context.newPage();
 try{
  for(let i=0;i<17;i++)await fixture.db.query("insert into zhishi_posts(slug,title,published_on,markdown) values($1,$2,'2024-01-01','text')",['pagination-'+i,'分页测试 '+i]);
  const total=(await fixture.db.query('select count(*)::int as count from zhishi_posts')).rows[0].count;
  await page.goto(base+'/articles');assert.equal(await page.locator('.archive-card').count(),15);
  await page.getByRole('link',{name:'下一页',exact:true}).click();assert.match(page.url(),/page=2/);assert.equal(await page.locator('.archive-card').count(),total-15);
  assert.equal(await page.locator('.pagination-info').textContent(),'第 2 / 2 页');
  await page.goto(base+'/articles?page=999');assert.match(page.url(),/page=2/);
 }finally{await fixture.db.query("delete from zhishi_posts where slug like 'pagination-%'");await context.close();}
});
