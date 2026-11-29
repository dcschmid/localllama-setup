import { compile } from '@mdx-js/mdx';

// A synchronous read of stdin fails with EAGAIN when a large manuscript arrives through a pipe on a busy machine; the stream waits for it.
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = Buffer.concat(chunks).toString('utf8');
const frontmatter = /^---\ntitle: ("[^\n]*")\nlang: (de|en)\n---\n\n/u.exec(input);
if (!frontmatter || typeof JSON.parse(frontmatter[1]) !== 'string') process.exit(1);
await compile(input.slice(frontmatter[0].length));
