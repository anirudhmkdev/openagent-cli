import { Catalogue } from "../src/providers/catalogue";
import { loadAdapter } from "../src/providers/registry";

const catalogue = new Catalogue();
catalogue.setData(await Bun.file(".qa/catalogue.json").json());
const packages = [...new Set(catalogue.providers().map((p) => p.npm))],
  adapters = [];
for (const name of packages) {
  try {
    const factory = await loadAdapter(name);
    adapters.push({ package: name, status: "factory-loaded", factory: factory.name });
  } catch (error) {
    adapters.push({
      package: name,
      status: "not-loaded",
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}
const report = {
  at: new Date().toISOString(),
  providers: catalogue.providers().length,
  textModels: catalogue.models().length,
  adapters,
  realModelCalls: [],
};
await Bun.write(".qa/provider-audit.json", JSON.stringify(report, null, 2));
console.log(
  JSON.stringify(
    {
      providers: report.providers,
      adapterPackages: packages.length,
      factoriesLoaded: adapters.filter((a) => a.status === "factory-loaded").length,
      notLoaded: adapters.filter((a) => a.status !== "factory-loaded"),
      realModelCalls: [],
    },
    null,
    2,
  ),
);
