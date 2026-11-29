import { test } from "node:test";
import assert from "node:assert/strict";

import { providerForBaseUrl, providerForModel, AI_PROVIDER_PRESETS } from "../../src/lib/ai-providers.ts";

test("官方 AI 端点按 URL hostname 识别,不受大小写/端口/路径影响", () => {
  assert.equal(providerForBaseUrl(" HTTPS://API.OPENAI.COM:8443/v1 ").id, "openai");
  assert.equal(providerForBaseUrl("https://api.deepseek.com/v1").id, "deepseek");
  assert.equal(providerForBaseUrl("https://ark.cn-beijing.volces.com/api/v3").id, "volcengine");
  assert.equal(providerForBaseUrl("https://dashscope.aliyuncs.com/compatible-mode/v1").id, "qwen");
  assert.equal(providerForBaseUrl("https://generativelanguage.googleapis.com/v1beta/openai").id, "gemini");
  assert.equal(providerForBaseUrl("https://api.anthropic.com/v1").id, "anthropic");
});

test("URL 路径或查询串伪造供应商域名时,不得误判为官方供应商", () => {
  assert.equal(providerForBaseUrl("https://my-gateway.example/api.openai.com/v1").id, "custom");
  assert.equal(providerForBaseUrl("https://example.com/?next=api.anthropic.com").id, "custom");
  assert.equal(providerForBaseUrl("not a url containing deepseek.com").id, "custom");
});

test("模型识别结果仍优先于端点回退", () => {
  assert.equal(providerForModel("claude-custom", "https://api.openai.com/v1").id, "anthropic");
  assert.equal(providerForModel("my-custom-model", "https://api.openai.com/v1").id, "openai");
});

test("预设供应商都有可识别的端点和协议", () => {
  for (const provider of AI_PROVIDER_PRESETS) {
    const inferred = providerForBaseUrl(provider.baseUrl);
    assert.equal(inferred.id, provider.id, provider.baseUrl);
    assert.equal(inferred.protocol, provider.protocol, provider.baseUrl);
  }
});
