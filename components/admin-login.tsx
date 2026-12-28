'use client';
import { useEffect, useRef, useState } from 'react';

export function LoginForm({
  otpRequired = false,
  close,
  lifecycle,
}: {
  otpRequired?: boolean;
  close?: () => void;
  lifecycle?: { cancelled: boolean; busy: (value: boolean) => void; failure: () => void };
}) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const otp = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        const password = input.current?.value;
        if (!password || pending) return;
        setPending(true);
        lifecycle?.busy(true);
        setError('');
        try {
          const response = await fetch('/api/admin/session', {
            method: 'POST',
            signal: AbortSignal.timeout(45000),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password, otp: otp.current?.value }),
          });
          if (!response.ok && lifecycle?.cancelled) return;
          if (!response.ok) throw new Error((await response.json()).error ?? '登录失败');
          if (lifecycle?.cancelled) {
            // A cancelled fetch may already have set a cookie. Wait for the
            // response and revoke the newly issued session before allowing a retry.
            if (
              !(await fetch('/api/admin/session', { method: 'DELETE', signal: AbortSignal.timeout(30000) }))
                .ok
            )
              lifecycle.failure();
            return;
          }
          location.assign('/admin');
        } catch (error) {
          if (lifecycle?.cancelled) {
            lifecycle.failure();
            return;
          }
          setError(
            error instanceof Error && error.name === 'TimeoutError'
              ? '登录超时，请刷新后核对登录状态。'
              : error instanceof Error
                ? error.message
                : '登录失败',
          );
          setPending(false);
        } finally {
          lifecycle?.busy(false);
        }
      }}
    >
      <h2 className="admin-modal-title" id="admin-login-title">
        后台入口
      </h2>
      <div className="admin-modal-input-group">
        <input
          ref={input}
          className="admin-modal-input"
          type="password"
          id="adminPassword"
          aria-label="后台密码"
          placeholder="输入密码"
          autoComplete="current-password"
          required
        />
      </div>
      {otpRequired && (
        <div className="admin-modal-input-group">
          <input
            className="admin-modal-input"
            ref={otp}
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            aria-label="动态验证码"
            placeholder="6 位动态验证码"
            autoComplete="one-time-code"
            required
          />
        </div>
      )}
      {error && (
        <p className="admin-login-error" role="alert">
          {error}
        </p>
      )}
      <div className="admin-modal-actions">
        {close ? (
          <button className="admin-modal-btn admin-modal-btn-cancel" type="button" onClick={close}>
            取消
          </button>
        ) : (
          <a className="admin-modal-btn admin-modal-btn-cancel" href="/about">
            返回
          </a>
        )}
        <button
          className="admin-modal-btn admin-modal-btn-submit"
          id="adminSubmit"
          type="submit"
          disabled={pending}
        >
          进入
        </button>
      </div>
    </form>
  );
}
export function AboutLogin({ otpRequired = false }: { otpRequired?: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const lifecycle = useRef({ cancelled: false, busy: setBusy, failure: () => setFailed(true) });
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  function close() {
    lifecycle.current.cancelled = true;
    dialog.current?.close();
    setOpen(false);
    trigger.current?.focus();
  }
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="admin-trigger"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) {
            lifecycle.current.cancelled = false;
            setFailed(false);
            setOpen(true);
          }
        }}
      >
        Zhouc
      </button>
      {failed && <span role="alert">未能确认取消登录，请到后台检查登录状态并退出。</span>}
      {open && (
        <dialog
          ref={dialog}
          className="admin-modal active"
          id="adminModal"
          aria-labelledby="admin-login-title"
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <div className="admin-modal-content">
            <button type="button" className="admin-modal-close" aria-label="关闭" onClick={close}>
              ×
            </button>
            <LoginForm otpRequired={otpRequired} close={close} lifecycle={lifecycle.current} />
          </div>
        </dialog>
      )}
    </>
  );
}
