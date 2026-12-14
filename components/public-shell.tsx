'use client';
import { useEffect, useRef, useState } from 'react';

export function Header({current}:{current?:string}) {
 const [open,setOpen]=useState(false);
 const header=useRef<HTMLElement>(null);
 const toggle=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  const close=(event:MouseEvent)=>{if(!header.current?.contains(event.target as Node)) setOpen(false);};
  const escape=(event:KeyboardEvent)=>{if(event.key==='Escape' && open){setOpen(false);toggle.current?.focus();}};
  document.addEventListener('click',close);
  document.addEventListener('keydown',escape);
  return ()=>{document.removeEventListener('click',close);document.removeEventListener('keydown',escape);};
 },[open]);
 return <header ref={header}><div>
  <a className="site-brand" href="/" aria-label="知世首页"><span className="site-brand-title">知世</span></a>
  <button ref={toggle} type="button" className="nav-toggle" aria-label="切换导航" aria-expanded={open} aria-controls="site-nav" onClick={()=>setOpen(!open)}><span /><span /><span /></button>
  <nav className="site-nav" id="site-nav" aria-label="站点导航" data-open={open}>
   {[['/','首页'],['/articles','全部文章'],['/about','关于']].map(([url,label])=><a key={url} href={url} aria-current={current===url?'page':undefined} onClick={()=>setOpen(false)}>{label}</a>)}
  </nav>
 </div></header>;
}
export function PublicShell({current,stylesheet,children,main='main-content',footer}:{current?:string;stylesheet?:string;children:React.ReactNode;main?:string;footer?:React.ReactNode}) {
 return <>
  <link rel="stylesheet" href="/styles/site-nav.css?v=4" />
  <link rel="stylesheet" href={(stylesheet ?? "/styles/editorial-pages.css") + "?v=4"} />
  <a className="skip-link" href={'#'+main}>跳到主要内容</a>
  <Header current={current} />
  {children}
  <footer>
   <span className="footer-copy">{footer??'© 2024–2026 Zhouc'}</span>
   <span className="footer-sep" aria-hidden="true">·</span>
   <a className="footer-icp" href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">鄂ICP备2026075492号-1</a>
  </footer>
 </>;
}
export function HomeMotion() {
 useEffect(()=>{
  const track=(event:MouseEvent)=>{
   const target=event.target instanceof Element?event.target:null;
   const link=target?.closest<HTMLElement>('.post-link');
   if(!link) return;
   const box=link.getBoundingClientRect();
   link.style.setProperty('--mouse-x',event.clientX-box.left+'px');
   link.style.setProperty('--mouse-y',event.clientY-box.top+'px');
  };
  document.addEventListener('mousemove',track);
  return ()=>document.removeEventListener('mousemove',track);
 },[]);
 return null;
}
export function ScrollTop() {
 const [visible,setVisible]=useState(false);
 useEffect(()=>{
  const update=()=>setVisible(scrollY>300);
  update();window.addEventListener('scroll',update,{passive:true});
  return ()=>window.removeEventListener('scroll',update);
 },[]);
 return <button type="button" className={'scroll-to-top'+(visible?' visible':'')} aria-label="返回顶部" title="返回顶部" tabIndex={visible?0:-1}
  onClick={()=>window.scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})}>
  <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="18 15 12 9 6 15" /></svg>
 </button>;
}
