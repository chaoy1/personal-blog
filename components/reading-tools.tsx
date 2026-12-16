'use client';
import { useEffect, useRef, useState } from 'react';
import { sectionId } from '@/lib/content-types';

export type TocItem = { id: string; label: string };

export function ReadingTools({ initialItems = [] }: { initialItems?: TocItem[] }) {
  const [items, setItems] = useState<TocItem[]>(initialItems);
  const [active, setActive] = useState('');
  const progressRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const headings = [...document.querySelectorAll<HTMLHeadingElement>('.article-content h2')];
    headings.forEach((heading, index) => {
      if (!heading.id) heading.id = sectionId(heading.textContent ?? '', index);
    });
    const next = headings
      .map((heading) => ({ id: heading.id, label: heading.textContent?.trim() ?? '' }))
      .filter((item) => item.label);
    setItems((prev) =>
      prev.length === next.length &&
      prev.every((item, i) => item.id === next[i].id && item.label === next[i].label)
        ? prev
        : next,
    );
    if (location.hash && headings.length) {
      let decoded = '';
      try {
        decoded = decodeURIComponent(location.hash);
      } catch {
        decoded = location.hash;
      }
      const requested = headings.find(
        (heading) => '#' + encodeURIComponent(heading.id) === location.hash || '#' + heading.id === decoded,
      );
      requested?.scrollIntoView();
    }

    // Reading progress bar (GPU scaleX, rAF-throttled)
    const body = document.querySelector('.article-content');
    let raf = 0;
    const updateProgress = () => {
      raf = 0;
      const bar = progressRef.current;
      if (!bar) return;
      const rect = body?.getBoundingClientRect();
      if (!rect) return;
      const max = rect.height - window.innerHeight;
      const ratio =
        max > 0 ? Math.min(1, Math.max(0, -rect.top / max)) : Number(rect.bottom <= window.innerHeight);
      bar.style.transform = `scaleX(${ratio})`;
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(updateProgress);
    };
    const resize = new ResizeObserver(onScroll);
    if (body) resize.observe(body);
    resize.observe(document.documentElement);
    updateProgress();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });

    // Code block one-click copy buttons
    const copyButtons: HTMLButtonElement[] = [];
    const timers: number[] = [];
    document.querySelectorAll<HTMLPreElement>('.article-content pre').forEach((pre) => {
      if (pre.querySelector('.code-copy-btn')) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'code-copy-btn';
      button.textContent = '复制';
      button.setAttribute('aria-label', '复制代码');
      const text = pre.querySelector('code')?.textContent ?? pre.textContent ?? '';
      button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(text);
          button.textContent = '已复制';
          button.dataset.copied = '';
          const timer = window.setTimeout(() => {
            button.textContent = '复制';
            delete button.dataset.copied;
          }, 1800);
          timers.push(timer);
        } catch {
          button.textContent = '复制失败';
        }
      });
      pre.appendChild(button);
      copyButtons.push(button);
    });

    let observer: IntersectionObserver | null = null;
    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver(
        (entries) => {
          const visible = entries.find((entry) => entry.isIntersecting);
          if (visible) setActive(visible.target.id);
        },
        { rootMargin: '-15% 0px -70% 0px' },
      );
      headings.forEach((heading) => observer!.observe(heading));
    }

    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      resize.disconnect();
      observer?.disconnect();
      timers.forEach((id) => clearTimeout(id));
      copyButtons.forEach((btn) => btn.remove());
    };
  }, []);

  return (
    <>
      <div className="reading-progress" aria-hidden="true">
        <div className="reading-progress-bar" ref={progressRef} />
      </div>
      <nav className="article-toc" aria-label="文章目录" hidden={!items.length}>
        <p className="article-toc-label">本文目录</p>
        <ol className="article-toc-list">
          {items.map(({ id, label }) => (
            <li key={id}>
              <a
                href={'#' + encodeURIComponent(id)}
                className={active === id ? 'is-active' : undefined}
                onClick={(event) => {
                  const heading = document.getElementById(id);
                  if (!heading) return;
                  event.preventDefault();
                  heading.scrollIntoView({
                    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
                    block: 'start',
                  });
                  history.pushState(null, '', '#' + encodeURIComponent(id));
                  heading.classList.remove('is-target');
                  void heading.offsetWidth;
                  heading.classList.add('is-target');
                }}
              >
                {label}
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </>
  );
}
