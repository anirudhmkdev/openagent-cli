# Official documentation consulted

- [Bun installation/runtime](https://bun.sh/docs), [test preload configuration](https://bun.com/docs/test/configuration), [OS secret storage](https://bun.sh/docs/runtime/secrets).
- [OpenTUI](https://github.com/anomalyco/opentui), [Solid binding usage/build/test API](https://github.com/anomalyco/opentui/blob/main/packages/solid/README.md). Installed declarations determine the 0.9.19 resource-owner and native renderer APIs.
- [Vercel AI SDK](https://ai-sdk.dev/docs/introduction), [tool calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling), [streamText](https://ai-sdk.dev/docs/reference/ai-sdk-core/stream-text), [compatible endpoints](https://ai-sdk.dev/providers/openai-compatible-providers), native [Azure](https://ai-sdk.dev/providers/ai-sdk-providers/azure), [Bedrock](https://ai-sdk.dev/providers/ai-sdk-providers/amazon-bedrock) and [Vertex](https://ai-sdk.dev/providers/ai-sdk-providers/google-vertex) configuration.
- [Models.dev](https://models.dev/) and its public `api.json` catalogue (fetched during implementation; 330 providers observed).
- [OpenAI Codex authentication](https://developers.openai.com/codex/auth/), [official device-flow implementation](https://github.com/openai/codex/blob/main/codex-rs/login/src/device_code_auth.rs).
- [GitHub OAuth device authorization](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps), [Copilot CLI sign-in](https://docs.github.com/en/copilot/get-started/cli-quickstart).
- [TypeScript language server](https://github.com/typescript-language-server/typescript-language-server), [bubblewrap](https://github.com/containers/bubblewrap).
- [Ollama model listing](https://docs.ollama.com/api/tags) and [model details](https://docs.ollama.com/api/show); [LM Studio model listing and metadata](https://lmstudio.ai/docs/developer/rest/list).

Stable versions were resolved from npm rather than copied from documentation examples. Solid 1.9.21 is the latest within OpenTUI's supported peer range; the newer Solid 2 major is incompatible with these bindings. TypeScript 6.0.3 is an optional tsserver compatibility dependency, while TypeScript 7.1.2 is the application type checker.
