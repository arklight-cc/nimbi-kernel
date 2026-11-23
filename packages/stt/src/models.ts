import { join } from 'node:path';

/**
 * Speech recognition models that run on this PC.
 * All are quantized files published for sherpa-onnx and run on the CPU.
 * Transcribing Japanese audio from Node.js was confirmed on 2026-11-14 (the old bot).
 * English models are added with the English language pack (docs/DESIGN.md §9 step 7).
 */
export type ModelSpec = {
  /** offline: transcribes a whole utterance. online: gives partial results while the person speaks. */
  kind: 'offline' | 'online';
  label: string;
  /** Where it is downloaded from (a Hugging Face repository). */
  repo: string;
  files: string[];
  sizeMB: number;
  /** Builds the sherpa-onnx model config from the folder (and the configured language, for models that take one). */
  config: (dir: string, language: string) => Record<string, unknown>;
};

const transducer = (enc: string, dec: string, join_: string) => (dir: string) => ({
  transducer: { encoder: join(dir, enc), decoder: join(dir, dec), joiner: join(dir, join_) },
  tokens: join(dir, 'tokens.txt'),
});

export const MODELS: Record<string, ModelSpec> = {
  'reazonspeech-k2-v2': {
    kind: 'offline',
    label: 'ReazonSpeech K2 v2 (Japanese only)',
    repo: 'csukuangfj/reazonspeech-k2-v2',
    files: ['encoder-epoch-99-avg-1.int8.onnx', 'decoder-epoch-99-avg-1.onnx', 'joiner-epoch-99-avg-1.int8.onnx', 'tokens.txt'],
    sizeMB: 170,
    config: transducer('encoder-epoch-99-avg-1.int8.onnx', 'decoder-epoch-99-avg-1.onnx', 'joiner-epoch-99-avg-1.int8.onnx'),
  },
  'moonshine-base-ja': {
    kind: 'offline',
    label: 'Moonshine base Japanese',
    repo: 'csukuangfj2/sherpa-onnx-moonshine-base-ja-quantized-2026-02-27',
    files: ['encoder_model.ort', 'decoder_model_merged.ort', 'tokens.txt'],
    sizeMB: 141,
    config: (dir) => ({
      moonshine: { encoder: join(dir, 'encoder_model.ort'), mergedDecoder: join(dir, 'decoder_model_merged.ort') },
      tokens: join(dir, 'tokens.txt'),
    }),
  },
  'parakeet-ja': {
    kind: 'offline',
    label: 'Parakeet TDT-CTC 0.6B Japanese (NVIDIA)',
    repo: 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt_ctc-0.6b-ja-35000-int8',
    files: ['model.int8.onnx', 'tokens.txt'],
    sizeMB: 656,
    config: (dir) => ({ nemoCtc: { model: join(dir, 'model.int8.onnx') }, tokens: join(dir, 'tokens.txt') }),
  },
  'sense-voice': {
    kind: 'offline',
    // The 2025-09-09 release is tuned for Cantonese and writes Japanese in kanji only. Use the 2024-07-17 release.
    label: 'SenseVoice Small (2024-07-17 release)',
    repo: 'csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17',
    files: ['model.int8.onnx', 'tokens.txt'],
    sizeMB: 240,
    config: (dir, language) => ({
      senseVoice: { model: join(dir, 'model.int8.onnx'), language: language || 'auto', useInverseTextNormalization: 1 },
      tokens: join(dir, 'tokens.txt'),
    }),
  },
  'funasr-nano': {
    kind: 'offline',
    label: 'Fun-ASR-Nano (Chinese, English, Japanese)',
    repo: 'csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30',
    files: ['embedding.int8.onnx', 'encoder_adaptor.int8.onnx', 'llm.int8.onnx', 'Qwen3-0.6B/merges.txt', 'Qwen3-0.6B/tokenizer.json', 'Qwen3-0.6B/vocab.json'],
    sizeMB: 1010,
    config: (dir) => ({
      funasrNano: {
        encoderAdaptor: join(dir, 'encoder_adaptor.int8.onnx'),
        llm: join(dir, 'llm.int8.onnx'),
        embedding: join(dir, 'embedding.int8.onnx'),
        tokenizer: join(dir, 'Qwen3-0.6B'),
      },
      tokens: '',
    }),
  },
  'funasr-mlt-nano': {
    kind: 'offline',
    // No official sherpa-onnx files exist; this is a conversion published by an individual.
    // The repository has no description or track record, so only recognition results can show it is really MLT.
    label: 'Fun-ASR-MLT-Nano (31 languages; unofficial third-party conversion)',
    repo: 'lorneluo/sherpa-onnx-funasr-mlt-nano-int8-2512',
    files: ['embedding.int8.onnx', 'encoder_adaptor.int8.onnx', 'llm.int8.onnx', 'Qwen3-0.6B/merges.txt', 'Qwen3-0.6B/tokenizer.json', 'Qwen3-0.6B/vocab.json'],
    sizeMB: 1010,
    config: (dir) => ({
      funasrNano: {
        encoderAdaptor: join(dir, 'encoder_adaptor.int8.onnx'),
        llm: join(dir, 'llm.int8.onnx'),
        embedding: join(dir, 'embedding.int8.onnx'),
        tokenizer: join(dir, 'Qwen3-0.6B'),
      },
      tokens: '',
    }),
  },
  'qwen3-asr-0.6b': {
    kind: 'offline',
    label: 'Qwen3-ASR 0.6B',
    repo: 'csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25',
    files: ['conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx', 'tokenizer/merges.txt', 'tokenizer/tokenizer_config.json', 'tokenizer/vocab.json'],
    sizeMB: 987,
    config: (dir) => ({
      qwen3Asr: {
        convFrontend: join(dir, 'conv_frontend.onnx'),
        encoder: join(dir, 'encoder.int8.onnx'),
        decoder: join(dir, 'decoder.int8.onnx'),
        tokenizer: join(dir, 'tokenizer'),
      },
      tokens: '',
    }),
  },
  'zipformer-multi-streaming': {
    kind: 'online',
    label: 'Multilingual zipformer (partial results; 8 languages including Japanese)',
    repo: 'csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10',
    files: [
      'encoder-epoch-75-avg-11-chunk-16-left-128.int8.onnx',
      'decoder-epoch-75-avg-11-chunk-16-left-128.onnx',
      'joiner-epoch-75-avg-11-chunk-16-left-128.int8.onnx',
      'tokens.txt',
    ],
    sizeMB: 339,
    config: transducer(
      'encoder-epoch-75-avg-11-chunk-16-left-128.int8.onnx',
      'decoder-epoch-75-avg-11-chunk-16-left-128.onnx',
      'joiner-epoch-75-avg-11-chunk-16-left-128.int8.onnx',
    ),
  },
  ...Object.fromEntries(
    (['80ms', '160ms', '560ms'] as const).map((chunk): [string, ModelSpec] => [
      `nemotron-3.5-${chunk}`,
      {
        kind: 'online',
        label: `Nemotron 3.5 ASR Streaming (partial results; ${chunk} steps)`,
        repo: `csukuangfj2/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-${chunk}-int8-2026-06-11`,
        files: ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'],
        sizeMB: 682,
        config: transducer('encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx'),
      },
    ]),
  ),
};

/** Where a model is kept. Default: data/models/<name>. */
export const modelDir = (name: string, root = join('data', 'models')) => join(root, name);
