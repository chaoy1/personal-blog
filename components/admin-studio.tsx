'use client';
import { useRef, useState, type FormEvent, type ChangeEvent } from 'react';
import { articlePath, displayDate, type PostSummary } from '@/lib/content-types';
type ProfileSummary={title:string;excerpt:string;updatedAt?:string};
type Props={posts:PostSummary[];profile:ProfileSummary;warning:string};
const maxBytes=32*1024*1024;
async function jsonRequest(url:string,body:unknown){
 const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const data=await response.json();
 if(!response.ok)throw new Error(data.error??'请求失败，请重试');
 return data;
}
export function AdminStudio({posts,profile,warning}:Props){
 const [target,setTarget]=useState<'articles'|'about'>('articles');
 const [replacement,setReplacement]=useState<PostSummary|null>(null);
 const [file,setFile]=useState<File|null>(null);
 const [busy,setBusy]=useState(false);
 const [dragging,setDragging]=useState(false);
 const [message,setMessage]=useState('');
 const [error,setError]=useState(false);
 const [published,setPublished]=useState<{href:string;label:string}|null>(null);
 const [filter,setFilter]=useState('');
 const [ticket,setTicket]=useState<string|null>(null);
 const heading=useRef<HTMLHeadingElement>(null);
 const fileInput=useRef<HTMLInputElement>(null);
 function clear(){setFile(null);setTicket(null);setMessage('');setError(false);setPublished(null);if(fileInput.current)fileInput.current.value='';}
 function select(files:FileList|null){
  if(busy||!files?.length)return;
  const [selected, ...extraFiles] = Array.from(files);
  clear();
  if(extraFiles.length || !/\.md$/i.test(selected.name)){setMessage('请选择一个 .md 文件。');setError(true);}
  else if(selected.size<1||selected.size>maxBytes){setMessage('Markdown 文件须为 1 字节至 32 MB。');setError(true);}
  else setFile(selected);
 }
 function update(post:PostSummary|null,isAbout=!post){
  if(busy)return;setTarget(isAbout?'about':'articles');setReplacement(post);clear();heading.current?.focus();
 }
 async function submit(event:FormEvent){
  event.preventDefault();if(busy||!file)return;
  setBusy(true);setError(false);setPublished(null);setMessage('正在上传…');
  try{
   let current=ticket;
   if(!current){
    const result=await jsonRequest('/api/admin/uploads',{filename:file.name,size:file.size,target,id:replacement?.id});
    const response=await fetch(result.signedUrl,{method:'PUT',headers:{'Content-Type':'text/markdown','Cache-Control':'max-age=0'},body:file});
    if(!response.ok)throw new Error('Markdown 上传失败，请重试。');
    current=result.ticket;setTicket(current);
   }
   setMessage('正在发布…');
   const result=await jsonRequest('/api/admin/publish',{ticket:current});
   setMessage((target==='about'?'介绍已更新':replacement?'文章已更新':'文章已发布')+(result.mediaCount?' · 已保存 '+result.mediaCount+' 张图片':''));
   setPublished({href:result.href,label:target==='about'?'查看介绍':'查看文章'});
   setFile(null);setTicket(null);setReplacement(null);
   // Reload just this page's server data without losing the successful upload feedback.
   const snapshot=await fetch('/api/admin/inventory').then(response=>response.ok?response.json():null).catch(()=>null);
   if(snapshot){setInventory(snapshot.posts);setProfile(snapshot.profile);}
  }catch(error){
   setMessage(error instanceof Error?error.message:'无法连接后台，请稍后重试。');setError(true);
   // A consumed/expired ticket can be replaced by selecting the same file again.
  }finally{setBusy(false);if(fileInput.current)fileInput.current.value='';}
 }
 const [inventory,setInventory]=useState(posts);
 const [about,setProfile]=useState(profile);
 const keyword=filter.trim().toLocaleLowerCase();
 const filtered=inventory.filter(post=>post.title.toLocaleLowerCase().includes(keyword));
 const latest=inventory.map(post=>post.date).sort().at(-1);
 const size=file?file.size<1024*1024?Math.ceil(file.size/1024)+' KB':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(file.size/1024/1024)+' MB':'';
 const download=(id?:string)=>'/api/admin/markdown?'+(id?'id='+encodeURIComponent(id):'target=about');
 return <>
  <header className="studio-header"><div className="studio-header-inner">
   <a className="studio-brand" href="/" aria-label="思迹首页">思<span>迹</span><small>案头</small></a>
   <nav className="studio-nav" aria-label="站点导航"><a href="/articles">全部文章</a><a href="/about">关于</a><a className="back-link" href="/"><span aria-hidden="true">←</span> 返回首页</a>
    <button className="logout-link" type="button" onClick={async()=>{const response=await fetch('/api/admin/session',{method:'DELETE'});if(response.ok)location.assign('/about');}}>退出</button>
   </nav>
  </div></header>
  <main className="studio-main">
   <section className="studio-intro" aria-labelledby="studio-title"><h1 id="studio-title">内容管理</h1><dl className="studio-stats"><div><dt>已发布文章</dt><dd id="stat-posts">{inventory.length}</dd></div><div><dt>最近更新</dt><dd id="stat-latest">{latest?displayDate(latest):'—'}</dd></div></dl></section>
   <div className="studio-layout">
    <form className="upload-form" aria-labelledby="upload-title" onSubmit={submit}>
     <div className="panel-head"><h2 id="upload-title" tabIndex={-1} ref={heading}>上传 Markdown</h2></div>
     <div className="publish-target" role="radiogroup" aria-label="上传类型">
      {(['articles','about'] as const).map(value=><label key={value}><input type="radio" name="target" value={value} checked={target===value} disabled={busy} onChange={()=>{setTarget(value);setReplacement(null);clear();}}/><span>{value==='articles'?'文章':'个人介绍'}</span></label>)}
     </div>
     <div className="replacement" hidden={!replacement}><span className="replacement-mark" aria-hidden="true">↻</span><span id="replacement-title">{replacement?'正在更新 '+replacement.title:''}</span><button type="button" id="cancel-replacement" disabled={busy} onClick={()=>update(null,false)}>取消更新</button></div>
     <label className="drop-zone" htmlFor="markdown-file" data-selected={file?'':undefined} data-dragging={dragging?'':undefined} data-busy={busy?'':undefined}
      onDragOver={event=>{event.preventDefault();if(!busy)setDragging(true);}} onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))setDragging(false);}}
      onDrop={event=>{event.preventDefault();setDragging(false);select(event.dataTransfer.files);}}>
      <input ref={fileInput} id="markdown-file" type="file" accept=".md,text/markdown" aria-label="Markdown 文件" aria-describedby="file-hint" disabled={busy} onChange={(event:ChangeEvent<HTMLInputElement>)=>select(event.target.files)}/>
      <span className="file-mark" aria-hidden="true"><span>MD</span></span><span className="drop-title">{file?.name??'拖放文件'}</span><span className="drop-action">{file?'更换文件':'选择文件'}</span><span className="file-hint" id="file-hint">{file?size+' · .md':'UTF-8 · .md · 最大 32 MB'}</span>
     </label>
     <div className="upload-actions"><p id="upload-status" role="status" aria-atomic="true" data-error={error?'':undefined}>{message}</p><button type="submit" disabled={busy||!file||Boolean(warning)}><span id="publish-label">{target==='about'?'更新介绍':replacement?'更新文章':'发布文章'}</span> <span aria-hidden="true">↗</span></button></div>
     <a id="published-link" href={published?.href} hidden={!published}><span id="published-label">{published?.label}</span> <span aria-hidden="true">↗</span></a>
    </form>
    <div className="inventory">
     <section aria-labelledby="about-heading" className="inventory-panel"><div className="panel-head"><h2 id="about-heading">当前个人介绍</h2></div>
      <div id="about-record"><div className="about-entry"><div className="record-details"><h3>{about.title}</h3><p>{about.excerpt}</p></div><div className="record-actions"><a href="/about">查看</a><a href={download()} download>下载 .md</a><button type="button" disabled={busy} onClick={()=>update(null)}>更新</button></div></div></div>
     </section>
     <section aria-labelledby="posts-heading" className="inventory-panel"><div className="panel-head"><h2 id="posts-heading">已发布文章 <span id="posts-count" aria-hidden="true">{inventory.length}</span></h2><input className="post-filter" id="post-filter" type="search" placeholder="搜索标题" aria-label="搜索已发布文章" value={filter} onChange={event=>setFilter(event.target.value)}/></div>
      <ul id="post-records" role="list">{filtered.map(post=><li key={post.id}><div className="record-details"><h3>{post.title}</h3><time dateTime={post.date}>{post.date}</time></div><div className="record-actions"><a href={articlePath(post.id)}>查看</a><a href={download(post.id)} download>下载 .md</a><button type="button" disabled={busy} onClick={()=>update(post,false)}>更新</button></div></li>)}</ul>
      <p className="empty-filter" id="empty-filter" hidden={filtered.length>0||!inventory.length}>没有匹配的文章。</p>
     </section>
     <p id="inventory-status" role="status">{warning}</p>
    </div>
   </div>
  </main><footer className="studio-footer">© 2024–2026 Zhouc</footer>
 </>;
}
