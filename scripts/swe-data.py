"""Prepare separate agent inputs and hidden grader data from a pinned dataset."""
import json
from pathlib import Path

from datasets import load_dataset


def main():
    manifest = json.loads(Path(__file__).with_name("swe-cases.json").read_text())
    chosen = {case["id"]: case for case in manifest["cases"]}
    dataset = load_dataset(manifest["dataset"], revision=manifest["revision"], split="test")
    grader = [row for row in dataset if row["instance_id"] in chosen]
    if len(grader) != len(chosen):
        raise ValueError("Pinned dataset does not contain the complete issue list")
    prompts = {}
    for row in grader:
        case = chosen[row["instance_id"]]
        if (row["repo"], row["base_commit"]) != (case["repo"], case["base"]):
            raise ValueError(f"Pinned base mismatch for {case['id']}")
        prompts[case["id"]] = row["problem_statement"]
    output = Path(".qa/swe")
    output.mkdir(parents=True, exist_ok=True)
    (output / "prompts.json").write_text(json.dumps(prompts), encoding="utf-8")
    (output / "grader.json").write_text(json.dumps(grader), encoding="utf-8")


if __name__ == "__main__":
    main()
