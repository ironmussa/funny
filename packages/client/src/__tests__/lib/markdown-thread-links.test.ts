import { describe, expect, test } from 'bun:test';

import { getMarkdownThreadLinkId } from '@/lib/markdown-thread-links';

const ORIGIN = 'https://funny.example.com';
const id = (href: string | null | undefined) => getMarkdownThreadLinkId(href, ORIGIN);

describe('getMarkdownThreadLinkId', () => {
  test('reads the grid route, the project thread route and the scratch route', () => {
    expect(id(`${ORIGIN}/threads?thread=t-1`)).toBe('t-1');
    expect(id(`${ORIGIN}/projects/p1/threads/t-2`)).toBe('t-2');
    expect(id(`${ORIGIN}/scratch/t-3`)).toBe('t-3');
  });

  test('reads root-relative paths', () => {
    expect(id('/threads?thread=t-1')).toBe('t-1');
    expect(id('/projects/p1/threads/t-2')).toBe('t-2');
    expect(id('/scratch/t-3')).toBe('t-3');
  });

  test('reads the routes behind an org prefix', () => {
    expect(id(`${ORIGIN}/acme/threads?thread=t-1`)).toBe('t-1');
    expect(id('/acme/projects/p1/threads/t-2')).toBe('t-2');
    expect(id('/acme/scratch/t-3')).toBe('t-3');
  });

  test('keeps the other query parameters and a fragment out of the id', () => {
    expect(id('/threads?left=kanban&thread=t-1#m')).toBe('t-1');
    expect(id(`${ORIGIN}/projects/p1/threads/t-2?left=inbox`)).toBe('t-2');
  });

  test('a URL on another host is not a thread link', () => {
    expect(id('https://other.example.com/threads?thread=t-1')).toBeNull();
    expect(id('http://funny.example.com/threads?thread=t-1')).toBeNull();
    expect(id('//other.example.com/scratch/t-3')).toBeNull();
    expect(id('https://github.com/acme/repo/projects/p1/threads/t-2')).toBeNull();
  });

  test('a path of the app that is not a thread is not a thread link', () => {
    expect(id('/threads')).toBeNull();
    expect(id('/threads?thread=')).toBeNull();
    expect(id('/projects/p1')).toBeNull();
    expect(id('/projects/p1/threads')).toBeNull();
    expect(id('/projects/p1/threads/t-2/extra')).toBeNull();
    expect(id('/scratch/new')).toBeNull();
    expect(id('/kanban')).toBeNull();
    expect(id(`${ORIGIN}/settings`)).toBeNull();
  });

  test('files, relative paths, other schemes and empty links are not thread links', () => {
    expect(id('src/threads/t-1.ts')).toBeNull();
    expect(id('threads?thread=t-1')).toBeNull();
    expect(id('mailto:a@b.c')).toBeNull();
    expect(id('javascript:alert(1)')).toBeNull();
    expect(id('')).toBeNull();
    expect(id(null)).toBeNull();
  });

  test('an id with characters outside a thread id is refused', () => {
    expect(id('/scratch/%3Cscript%3E')).toBeNull();
    expect(id('/threads?thread=a%20b')).toBeNull();
  });
});
