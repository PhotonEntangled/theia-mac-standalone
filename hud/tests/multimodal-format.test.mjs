import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_VISION_IMAGES,
  buildAttachmentPromptAndImages,
  messagesHaveImage,
} from '../app/lib/multimodalFormat.ts';

test('buildAttachmentPromptAndImages mixes images, video keyframes, inline text files, and memory_files refs', () => {
  const res = buildAttachmentPromptAndImages('Check these assets', [
    {
      id: 'a1',
      kind: 'image',
      name: 'ref.jpg',
      mime: 'image/jpeg',
      size: 12_345,
      previewUrl: 'data:image/jpeg;base64,aaa',
      dataUrls: ['data:image/jpeg;base64,aaa'],
    },
    {
      id: 'a2',
      kind: 'video',
      name: 'clip.mp4',
      mime: 'video/mp4',
      size: 2_048_000,
      memoryFileId: 'vid-123',
      frameCount: 2,
      previewUrl: 'data:image/jpeg;base64,v1',
      dataUrls: ['data:image/jpeg;base64,v1', 'data:image/jpeg;base64,v2'],
    },
    {
      id: 'a3',
      kind: 'file',
      name: 'notes.md',
      mime: 'text/markdown',
      size: 24,
      memoryFileId: 'doc-456',
      inlineText: '# Hello\nWorld',
    },
    {
      id: 'a4',
      kind: 'file',
      name: 'report.pdf',
      mime: 'application/pdf',
      size: 512_000,
      memoryFileId: 'pdf-789',
    },
  ]);

  assert.equal(res.images.length, 3);
  assert.equal(res.images[0]?.dataUrl, 'data:image/jpeg;base64,aaa');
  assert.match(res.promptText, /^Check these assets/);
  assert.match(res.promptText, /memory_files id="vid-123"/);
  assert.match(res.promptText, /2 keyframes attached/);
  assert.match(res.promptText, /memory_files id="doc-456"/);
  assert.match(res.promptText, /# Hello\nWorld/);
  assert.match(res.promptText, /memory_files id="pdf-789"/);
  assert.equal(res.summaryAttachments.length, 4);
});

test('buildAttachmentPromptAndImages caps vision images at MAX_VISION_IMAGES and defaults empty text', () => {
  const many = Array.from({ length: 8 }, (_, i) => ({
    id: `img_${i}`,
    kind: 'image',
    name: `p${i}.jpg`,
    mime: 'image/jpeg',
    size: 1000,
    dataUrls: [`data:image/jpeg;base64,${i}`],
  }));
  const res = buildAttachmentPromptAndImages('', many);
  assert.equal(res.images.length, MAX_VISION_IMAGES);
  assert.equal(res.promptText, 'Please inspect the attached image(s).');
});

test('messagesHaveImage detects image_url and input_image parts', () => {
  assert.equal(messagesHaveImage([{ content: 'plain text' }]), false);
  assert.equal(
    messagesHaveImage([{ content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,x' } }] }]),
    true,
  );
  assert.equal(
    messagesHaveImage([{ content: [{ type: 'input_image', image_url: 'data:image/png;base64,x' }] }]),
    true,
  );
});
