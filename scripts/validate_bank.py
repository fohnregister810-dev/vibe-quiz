# -*- coding: utf-8 -*-
"""Validate assets/data/terms.json schema, references, and English metadata coverage."""
import json
import sys
from pathlib import Path

BANK_PATH = Path(__file__).resolve().parent.parent / "assets" / "data" / "terms.json"


def main() -> int:
    errors = []
    data = json.loads(BANK_PATH.read_text(encoding="utf-8"))

    cat_ids = {c["id"] for c in data.get("categories", [])}
    terms = data.get("terms", [])
    phrases = data.get("phrases", [])
    workflows = data.get("workflows", [])
    scenarios = data.get("scenarios", [])
    critiques = data.get("promptCritiques", [])

    # Check term IDs uniqueness and required fields
    term_ids = set()
    req_term_fields = [
        "id", "term", "category", "kind", "definition",
        "enPron", "collocations", "enUsage", "enUsageRu", "enCloze", "related",
    ]
    for t in terms:
        tid = t.get("id")
        if not tid:
            errors.append("Term missing id")
            continue
        if tid in term_ids:
            errors.append(f"Duplicate term id: {tid}")
        term_ids.add(tid)
        if t.get("category") not in cat_ids:
            errors.append(f"Term {tid} has unknown category: {t.get('category')}")
        for f in req_term_fields:
            val = t.get(f)
            if val is None or val == "" or (isinstance(val, list) and len(val) == 0):
                errors.append(f"Term {tid} missing or empty field: {f}")
        if "___" not in t.get("enCloze", ""):
            errors.append(f"Term {tid} enCloze missing blank '___'")

    # Check related references
    for t in terms:
        tid = t["id"]
        for rel in t.get("related", []):
            if rel not in term_ids:
                errors.append(f"Term {tid} references unknown related id: {rel}")
            if rel == tid:
                errors.append(f"Term {tid} references itself in related")

    # Check phrases
    phrase_ids = set()
    for p in phrases:
        pid = p.get("id")
        if pid in phrase_ids:
            errors.append(f"Duplicate phrase id: {pid}")
        phrase_ids.add(pid)
        for f in ("id", "text", "en", "category", "use", "why"):
            if not p.get(f):
                errors.append(f"Phrase {pid} missing field: {f}")

    # Check workflows
    wf_ids = set()
    for w in workflows:
        wid = w.get("id")
        if wid in wf_ids:
            errors.append(f"Duplicate workflow id: {wid}")
        wf_ids.add(wid)
        for tid in w.get("termIds", []):
            if tid not in term_ids:
                errors.append(f"Workflow {wid} termIds has unknown term: {tid}")
        for step in w.get("steps", []):
            if step.get("termId") not in term_ids:
                errors.append(f"Workflow {wid} step has unknown termId: {step.get('termId')}")
            if not step.get("action") or not step.get("enLine"):
                errors.append(f"Workflow {wid} step missing action or enLine")

    # Check scenarios
    sc_ids = set()
    for sc in scenarios:
        sid = sc.get("id")
        if sid in sc_ids:
            errors.append(f"Duplicate scenario id: {sid}")
        sc_ids.add(sid)
        opts = sc.get("options", [])
        idx = sc.get("correctIndex")
        if len(opts) < 2 or not isinstance(idx, int) or not (0 <= idx < len(opts)):
            errors.append(f"Scenario {sid} has invalid options or correctIndex")
        for tid in sc.get("relatedTerms", []):
            if tid not in term_ids:
                errors.append(f"Scenario {sid} has unknown relatedTerm: {tid}")
        for f in ("situation", "snippet", "explanation", "enTakeaway"):
            if not sc.get(f):
                errors.append(f"Scenario {sid} missing field: {f}")

    # Check promptCritiques
    pc_ids = set()
    for pc in critiques:
        pid = pc.get("id")
        if pid in pc_ids:
            errors.append(f"Duplicate promptCritique id: {pid}")
        pc_ids.add(pid)
        opts = pc.get("options", [])
        idx = pc.get("correctIndex")
        if len(opts) < 2 or not isinstance(idx, int) or not (0 <= idx < len(opts)):
            errors.append(f"PromptCritique {pid} has invalid options or correctIndex")
        for tid in pc.get("relatedTerms", []):
            if tid not in term_ids:
                errors.append(f"PromptCritique {pid} has unknown relatedTerm: {tid}")
        for f in ("missingTag", "weakPrompt", "context", "explanation"):
            if not pc.get(f):
                errors.append(f"PromptCritique {pid} missing field: {f}")

    chunked_phrases = [p for p in phrases if p.get("chunks")]
    for p in chunked_phrases:
        if len(p["chunks"]) < 3:
            errors.append(f"Phrase {p['id']} has too few builder chunks")

    if errors:
        print(f"VALIDATION FAILED ({len(errors)} errors):")
        for e in errors:
            print("  -", e)
        return 1

    print(
        f"VALIDATION OK: {len(cat_ids)} categories, {len(terms)} terms (100% EN+related), "
        f"{len(phrases)} bilingual phrases ({len(chunked_phrases)} builder-ready), "
        f"{len(workflows)} workflows, {len(scenarios)} scenarios, {len(critiques)} prompt critiques."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
