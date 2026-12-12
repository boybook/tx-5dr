import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/*
 * Element styles for Markdown, written out because the app has no typography plugin.
 * Raw HTML in Markdown is not rendered, and react-markdown drops unsafe link schemes.
 */
const BASE = [
  'break-words text-foreground',
  '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
  '[&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_h4]:font-semibold',
  '[&_strong]:font-semibold [&_em]:italic [&_del]:line-through',
  '[&_a]:text-accent [&_a]:underline-offset-2 hover:[&_a]:underline',
  '[&_ul]:list-disc [&_ol]:list-decimal [&_li>ul]:my-0 [&_li>ol]:my-0',
  '[&_blockquote]:border-l-2 [&_blockquote]:border-separator [&_blockquote]:text-muted',
  '[&_code]:rounded [&_code]:bg-default [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.9em]',
  '[&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-default [&_pre_code]:bg-transparent [&_pre_code]:p-0',
  '[&_table]:w-full [&_table]:border-collapse [&_th]:border-b [&_th]:border-separator [&_th]:text-left [&_th]:font-medium',
  '[&_td]:border-b [&_td]:border-separator/60 [&_tr:last-child>td]:border-b-0',
  '[&_hr]:border-separator [&_img]:max-w-full [&_img]:rounded-lg',
].join(' ');

const SIZES = {
  md: [
    'text-sm leading-6',
    '[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-lg [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-base [&_h3]:mt-4 [&_h3]:mb-1.5 [&_h3]:text-sm [&_h4]:mt-3 [&_h4]:mb-1 [&_h4]:text-sm',
    '[&_p]:my-2.5 [&_ul]:my-2.5 [&_ol]:my-2.5 [&_ul]:pl-5 [&_ol]:pl-5 [&_li]:my-0.5',
    '[&_blockquote]:my-3 [&_blockquote]:pl-3 [&_pre]:my-3 [&_pre]:p-3 [&_pre]:text-xs',
    '[&_table]:my-3 [&_table]:text-sm [&_th]:px-2 [&_th]:py-1.5 [&_td]:px-2 [&_td]:py-1.5 [&_hr]:my-5 [&_img]:my-3',
  ].join(' '),
  sm: [
    'text-xs leading-5',
    '[&_h1]:mt-3 [&_h1]:mb-1 [&_h1]:text-sm [&_h2]:mt-3 [&_h2]:mb-1 [&_h2]:text-sm [&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:text-xs [&_h4]:mt-2 [&_h4]:mb-1 [&_h4]:text-xs',
    '[&_p]:my-1.5 [&_ul]:my-1.5 [&_ol]:my-1.5 [&_ul]:pl-4 [&_ol]:pl-4',
    '[&_blockquote]:my-2 [&_blockquote]:pl-2 [&_pre]:my-2 [&_pre]:p-2',
    '[&_table]:my-2 [&_th]:px-1.5 [&_th]:py-1 [&_td]:px-1.5 [&_td]:py-1 [&_hr]:my-3 [&_img]:my-2',
  ].join(' '),
};

interface MarkdownContentProps {
  markdown: string;
  size?: keyof typeof SIZES;
  className?: string;
}

export const MarkdownContent: React.FC<MarkdownContentProps> = ({ markdown, size = 'md', className = '' }) => (
  <div className={`${BASE} ${SIZES[size]} ${className}`}>
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
        img: ({ src, alt }) => <img src={typeof src === 'string' ? src : undefined} alt={alt ?? ''} loading="lazy" referrerPolicy="no-referrer" />,
      }}
    >
      {markdown}
    </ReactMarkdown>
  </div>
);
