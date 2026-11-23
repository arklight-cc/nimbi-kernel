/**
 * Candidate embedding models for searching memories.
 * All are ONNX and run with transformers.js (onnxruntime-node). No Python needed.
 * Downloaded from Hugging Face into data/models/embed on first use.
 */
export type Pooling = 'mean' | 'cls' | 'last';
export type Dtype = 'fp32' | 'fp16' | 'q8';

export type EmbedModelInfo = {
  name: string;
  /** Hugging Face repository. */
  repo: string;
  label: string;
  pooling: Pooling;
  /** Prefix for the searching side (what was said). As the model's authors specify. */
  queryPrefix: string;
  /** Prefix for the stored side (memories). */
  docPrefix: string;
  /** Weights used on GPU and CPU: half precision on GPU for speed, 8-bit on CPU for size. */
  dtype: { gpu: Dtype; cpu: Dtype };
  /** Approximate download size (GPU, CPU). */
  sizeMb: { gpu: number; cpu: number };
};

export const EMBED_MODELS: Record<string, EmbedModelInfo> = {
  'ruri-v3-310m': {
    name: 'ruri-v3-310m',
    repo: 'sirasagi62/ruri-v3-310m-ONNX', // an ONNX conversion of cl-nagoya/ruri-v3-310m (by a third party)
    label: 'Ruri v3 310m (Japanese only)',
    pooling: 'mean',
    // The model requires these Japanese prefixes ("search query: " / "search document: ")
    queryPrefix: '検索クエリ: ',
    docPrefix: '検索文書: ',
    dtype: { gpu: 'fp16', cpu: 'q8' },
    sizeMb: { gpu: 630, cpu: 320 },
  },
  'qwen3-embedding-0.6b': {
    name: 'qwen3-embedding-0.6b',
    repo: 'onnx-community/Qwen3-Embedding-0.6B-ONNX',
    label: 'Qwen3-Embedding 0.6B (multilingual)',
    pooling: 'last',
    // Changed from the old bot's Japanese instruction to English. Vectors made with the old text do not match
    queryPrefix: 'Instruct: Given a remark from a conversation, find the related past events\nQuery: ',
    docPrefix: '',
    dtype: { gpu: 'fp16', cpu: 'q8' },
    sizeMb: { gpu: 1200, cpu: 620 },
  },
  'bge-m3': {
    name: 'bge-m3',
    repo: 'Xenova/bge-m3',
    label: 'BGE-M3 (multilingual)',
    pooling: 'cls',
    queryPrefix: '',
    docPrefix: '',
    dtype: { gpu: 'fp16', cpu: 'q8' },
    sizeMb: { gpu: 1140, cpu: 570 },
  },
  'multilingual-e5-large': {
    name: 'multilingual-e5-large',
    repo: 'Xenova/multilingual-e5-large',
    label: 'multilingual-e5-large (multilingual)',
    pooling: 'mean',
    queryPrefix: 'query: ',
    docPrefix: 'passage: ',
    dtype: { gpu: 'fp16', cpu: 'q8' },
    sizeMb: { gpu: 1120, cpu: 560 },
  },
};
