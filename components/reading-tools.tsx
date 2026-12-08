'use client';
import { useEffect, useState } from 'react';
import { sectionId } from '@/lib/content-types';
export function ReadingTools() {
 const [items,setItems]=useState<{id:string;label:string}[]>([]);
 const [active,setActive]=useState('');
 useEffect(()=>{
  const headings=[...document.querySelectorAll<HTMLHeadingElement>('.article-content h2')];
  headings.forEach((heading,index)=>{ if(!heading.id) heading.id=sectionId(heading.textContent,index); });
  setItems(headings.map(heading=>({id:heading.id,label:heading.textContent})));
  if(location.hash && headings.length){
   const requested=headings.find(heading=>'#'+encodeURI(heading.id)===location.hash);
   requested?.scrollIntoView();
  }
  if(!('IntersectionObserver' in window)) return;
  const observer=new IntersectionObserver(entries=>{
   const visible=entries.find(entry=>entry.isIntersecting);
   if(visible) setActive(visible.target.id);
  },{rootMargin:'-15% 0px -70% 0px'});
  headings.forEach(heading=>observer.observe(heading));
  return ()=>observer.disconnect();
 },[]);
 return <nav className="article-toc" aria-label="文章目录" hidden={!items.length}>
  <p className="article-toc-label">本文目录</p><ol className="article-toc-list">{items.map(({id,label})=>
   <li key={id}><a href={'#'+id} className={active===id?'is-active':undefined} onClick={event=>{
    const heading=document.getElementById(id);
    if(!heading) return;
    event.preventDefault();heading.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});
    history.pushState(null,'','#'+id);heading.classList.remove('is-target');void heading.offsetWidth;heading.classList.add('is-target');
   }}>{label}</a></li>)}</ol>
 </nav>;
}
