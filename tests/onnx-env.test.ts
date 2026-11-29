import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelFileUrl } from '../src/adapters/embeddings/onnx-env.js';

test('model file URLs keep the remote subdirectory and trim the base slash', () => {
  assert.equal(
    modelFileUrl('https://hf-mirror.com/Xenova/multilingual-e5-small/resolve/main', {
      name: 'model_quantized.onnx',
      remote: 'onnx/model_quantized.onnx',
      minBytes: 1,
    }),
    'https://hf-mirror.com/Xenova/multilingual-e5-small/resolve/main/onnx/model_quantized.onnx',
  );
  assert.equal(
    modelFileUrl('https://example.test/model/', { name: 'tokenizer.json', minBytes: 1 }),
    'https://example.test/model/tokenizer.json',
  );
});
