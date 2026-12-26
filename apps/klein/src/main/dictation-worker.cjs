// One short-lived Electron utility process per recording. Native inference
// never blocks the window, and cancellation releases both models and audio.
const { join } = require("node:path");
const { availableParallelism } = require("node:os");
const { initWhisper } = require("@fugood/whisper.node");
const { loadModel } = require("@fugood/llama.node");

const threads = Math.min(6, availableParallelism());
const vocabulary = "Klein, Claude, Claude Code, Codex, ChatGPT, OpenAI, GitHub, TypeScript, JavaScript, Python, React, npm, pnpm, CLI, API, JSON, pull request.";

async function recognize(dir, samples) {
  const whisper = await initWhisper({ filePath: join(dir, "ggml-small.en-q5_1.bin"), useGpu: false });
  try {
    const { segments } = await whisper.transcribeData(samples, {
      language: "en", maxThreads: threads, audioCtx: "auto", suppressNst: true, prompt: vocabulary,
    }).promise;
    return segments.filter(segment => segment.noSpeechProb < 0.6)
      .map(segment => segment.text).join("").trim();
  } finally {
    await whisper.release();
  }
}

// "S1-mini" by "Superwhisper" requires this exact system message, the
// control line, greedy decoding and Qwen3's non-thinking chat template.
async function clean(dir, transcript) {
  const model = await loadModel({
    model: join(dir, "s1-mini-q4_k_m.gguf"), n_ctx: 2048, n_batch: 128, n_threads: threads, n_gpu_layers: 0,
  });
  try {
    const result = await model.completion({
      messages: [
        { role: "system", content: "You are a text normalizer for speech-to-text transcripts. The input begins with a control line specifying the styling, structure, and context settings; clean the transcript to match those settings and output only the cleaned text." },
        { role: "user", content: "[Styling: semi-formal] [Structure: prose] [Context: general]\n" + transcript },
      ],
      jinja: true, enable_thinking: false, temperature: 0, n_predict: 768,
    });
    return result.truncated || result.stopped_limited ? transcript : result.text.trim();
  } finally {
    await model.release();
  }
}

process.parentPort.once("message", async ({ data: { dir, samples } }) => {
  const raw = await recognize(dir, samples);
  const text = raw ? await clean(dir, raw).catch(() => raw) : "";
  process.parentPort.postMessage(text);
});
