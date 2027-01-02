# Real-repository evaluation

The 20-case subset spans Astropy, Sphinx and SymPy. The [case manifest](../scripts/swe-cases.json) pins the dataset revision, issue IDs and repository base commits. Each version gets the same issue prompt, exact source revision, model endpoint, file tools and step and time budgets. The separate SWE-bench Docker grader applies its hidden test patches after predictions are saved.

## Prepare data and the historical baseline

From the CLI checkout, with Python `datasets`, `swebench`, Docker and Bun available, run the following in PowerShell.

```powershell
bun run bench:swe --list
python scripts/swe-data.py
git archive --format=zip --output=.qa/swe/v03.zip 7f6667b4eed191078ac867ca042ce6f34f5af2ac src
Expand-Archive .qa/swe/v03.zip .qa/baseline-0.3.0
```

Use the same tool-capable model in both commands. For a compatible endpoint replace the model and URL with your own. Paid endpoints may incur charges.

```powershell
$modelArgs = @('--provider', 'compatible', '--model', 'MODEL_ID', '--base-url', 'http://127.0.0.1:8080/v1')
bun run bench:swe --baseline @modelArgs
bun run bench:swe @modelArgs
```

Supply `--id` for a single case. Prediction generation uses disposable checkouts under `.qa/swe`, which remain available for debugging. The grader data lives outside those checkouts. Metrics are measured from the start of the agent run and include capped tool use, reported tokens, estimated API cost when known and unanswered requests for human input.

## Grade and compare

Use a fresh run ID for each invocation. SWE-bench can cache prior results for a reused run ID.

```powershell
python -m swebench.harness.run_evaluation --dataset_name .qa/swe/grader.json --predictions_path .qa/swe/0.3.0/predictions.json --max_workers 2 --run_id oa-v03
python -m swebench.harness.run_evaluation --dataset_name .qa/swe/grader.json --predictions_path .qa/swe/0.4.0/predictions.json --max_workers 2 --run_id oa-v04
```

Copy the respective official JSON reports to `.qa/swe/score-0.3.0.json` and `.qa/swe/score-0.4.0.json` and run `bun run bench:swe --compare`. Use the same `--id` if you ran a single case. The comparison reports resolved tasks, elapsed agent time, tokens, cost and interventions. It requires metrics for both versions and the official grader output.

SWE-bench details and infrastructure requirements are in the [official harness guide](https://www.swebench.com/SWE-bench/reference/harness/).
