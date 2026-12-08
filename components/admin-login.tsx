'use client';
import { useEffect, useRef, useState } from 'react';

export function LoginForm({close}:{close?:()=>void}) {
 const [error,setError]=useState('');
 const [pending,setPending]=useState(false);
 const input=useRef<HTMLInputElement>(null);
 useEffect(()=>{input.current?.focus();},[]);
 return <form onSubmit={async event=>{
  event.preventDefault();
  const password=input.current?.value;
  if(!password||pending) return;
  setPending(true);setError('');
  try{
   const response=await fetch('/api/admin/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})});
   if(!response.ok) throw new Error((await response.json()).error ?? '登录失败');
   location.assign('/admin');
  }catch(error){setError(error instanceof Error?error.message:'登录失败');setPending(false);}
 }}>
  <h2 className="admin-modal-title" id="admin-login-title">后台入口</h2>
  <div className="admin-modal-input-group"><input ref={input} className="admin-modal-input" type="password" id="adminPassword" aria-label="后台密码" placeholder="输入密码" autoComplete="current-password" required /></div>
  {error&&<p className="admin-login-error" role="alert">{error}</p>}
  <div className="admin-modal-actions">
   {close?<button className="admin-modal-btn admin-modal-btn-cancel" type="button" onClick={close}>取消</button>:<a className="admin-modal-btn admin-modal-btn-cancel" href="/about">返回</a>}
   <button className="admin-modal-btn admin-modal-btn-submit" id="adminSubmit" type="submit" disabled={pending}>进入</button>
  </div>
 </form>;
}
export function AboutLogin() {
 const [open,setOpen]=useState(false);
 const trigger=useRef<HTMLButtonElement>(null);
 const dialog=useRef<HTMLDialogElement>(null);
 function close(){dialog.current?.close();setOpen(false);trigger.current?.focus();}
 useEffect(()=>{if(open) dialog.current?.showModal();},[open]);
 return <>
  <button ref={trigger} type="button" className="admin-trigger" onClick={()=>setOpen(true)}>Zhouc</button>
  {open&&<dialog ref={dialog} className="admin-modal active" id="adminModal" aria-labelledby="admin-login-title" onCancel={event=>{event.preventDefault();close();}}
    onClick={event=>{if(event.target===event.currentTarget) close();}}>
   <div className="admin-modal-content"><button type="button" className="admin-modal-close" aria-label="关闭" onClick={close}>×</button><LoginForm close={close} /></div>
  </dialog>}
 </>;
}
