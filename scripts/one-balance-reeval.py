"""Re-evaluate an existing YUANSHI-ONE checkpoint with the CURRENT eval.py (no training, no promotion).

Why: the ONE class-balance comparison needs the r4 baseline report on the same test window with the
new eval additions (paired edge vs alwaysDown, regime proxies, label/cost basis).  r4 was trained
before those fields existed, so we load the r4 checkpoint, predict val/test on the same fixed split,
and rebuild the report in an isolated directory.  active/deploy/config are never written.

Usage (from anywhere):
  python scripts/one-balance-reeval.py --ckpt <r4.pt> --out-dir <isolated dir> --tag r4-reeval \
      [--orig-report <original r4_report.json>]
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

DEFAULT_FM = r"C:\deepseek-harness\repos\Project-YUANSHI\tools\yuanshi_macro\fullmarket"


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="re-evaluate an existing ONE checkpoint with current eval.py (isolated)")
    p.add_argument("--ckpt", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--tag", default="reeval")
    p.add_argument("--orig-report", default=None, help="optional original report JSON to cross-check overall metrics")
    p.add_argument("--fm-dir", default=DEFAULT_FM)
    p.add_argument("--data-dir", default=r"C:\deepseek-harness\fullmarket-live-data")
    p.add_argument("--state-dir", default=r"C:\deepseek-harness\fullmarket-state")
    p.add_argument("--evidence-state-dir", default=r"C:\Users\peng\.dsh\d01-quant\state")
    p.add_argument("--device", default="cuda")
    args = p.parse_args(argv)

    fm = Path(args.fm_dir)
    if str(fm) not in sys.path:
        sys.path.insert(0, str(fm))
    import numpy as np  # noqa: E402
    import torch  # noqa: E402

    import v3_train as V3T  # noqa: E402
    import v3_data as V3D  # noqa: E402
    import v3_model as V3M  # noqa: E402
    import eval as FME  # noqa: E402
    import dataset as FMD  # noqa: E402

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    ckpt_path = Path(args.ckpt)
    ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    if ck.get("model") != "fullmarket_v3":
        raise SystemExit(f"not a fullmarket_v3 ckpt: {ckpt_path}")
    device = torch.device("cuda" if (str(args.device) != "cpu" and torch.cuda.is_available()) else "cpu")

    # Same fixed split / feature contract as the r4 report.  NOTE: one_train.py's --train-end/--val-start/
    # --val-end/--test-start overrides do not reach FMD.build_dataset (defaults are bound at def time), so
    # both r4 and this re-eval use the module defaults: train<=2026-09-30, val 2026-10-01..10-31, test>=2026-11-01.
    t_data = time.time()
    ds = V3D.build_v3_dataset(args.data_dir, args.state_dir, profiles=FMD.PROFILES, seq_len=int(FMD.SEQ_LEN), contract="all",
                              allow_pending=False, allow_missing_evidence=False, evidence_state_dir=str(args.evidence_state_dir), log=V3T.log)
    data_elapsed = round(time.time() - t_data, 2)
    print(f"[reeval] data: train={len(ds.samples['train']['row'])} val={len(ds.samples['val']['row'])} test={len(ds.samples['test']['row'])}", flush=True)

    att = bool((ck.get("attention") or {}).get("implemented", True))
    model = V3M.build_model_v3(ds.Fa, ds.Fm, ds.Fe, len(ds.keys), n_kinds=4, n_profiles=len(ds.profiles), dropout=0.0, use_attention=att).to(device)
    states = ck.get("states") or []
    if not states:
        raise SystemExit("ckpt has no states")
    sd = states[0]["state_dict"]
    res = model.load_state_dict(sd, strict=False)
    if len(res.missing_keys) or len(res.unexpected_keys):
        print(f"[reeval] WARN load missing={res.missing_keys[:5]} unexpected={res.unexpected_keys[:5]}", flush=True)
    model.eval()
    t_pred = time.time()
    pv, _ = V3T.predict_blocks(model, ds, "val", ds.blocks["val"], device)
    pt, _ = V3T.predict_blocks(model, ds, "test", ds.blocks["test"], device)
    pred_elapsed = round(time.time() - t_pred, 2)
    n_val = len(ds.samples["val"]["row"])
    n_test = len(ds.samples["test"]["row"])
    val_idx = np.arange(n_val, dtype=np.int64)
    test_idx = np.arange(n_test, dtype=np.int64)
    covered_t = float((pt.sum(axis=1) > 1e-6).mean())
    covered_v = float((pv.sum(axis=1) > 1e-6).mean())
    print(f"[reeval] coverage val={covered_v:.6f} test={covered_t:.6f}", flush=True)

    cfg = dict(ck.get("config") or {})
    cfg.update({"version": ck.get("version"), "createdAt": ck.get("createdAt"), "device": str(device),
                "gpuName": (torch.cuda.get_device_name(0) if device.type == "cuda" else None), "torchVersion": str(torch.__version__)})
    if not cfg.get("classBalance"):
        cfg["classBalance"] = {"enabled": False, "mode": "none", "note": "checkpoint trained before class-balance options were added (legacy unweighted CE)"}
    seed_infos = [{"seed": s.get("seed"), "epochs": s.get("epochs"), "bestEpoch": s.get("best_epoch"), "bestValAcc": s.get("val_acc")} for s in states]
    timing = {"elapsedSec": round(time.time() - t0, 2), "trainElapsedSec": None, "dataElapsedSec": data_elapsed, "predictElapsedSec": pred_elapsed}
    rep_path = out_dir / f"{args.tag}_report.json"
    md_path = out_dir / f"{args.tag}_REPORT.md"
    report = FME.build_report(ds, logits_val=pv, logits_test=pt, val_idx=val_idx, test_idx=test_idx,
                              seed_infos=seed_infos, config=cfg, timing=timing,
                              checkpoint_paths={"ckpt": str(ckpt_path), "report": str(rep_path), "markdown": str(md_path)},
                              extra_notes=["post-hoc re-evaluation of an existing checkpoint with updated eval.py; no training, no promotion",
                                           "test window and split are the same fixed defaults as the original r4 report"])
    report["classBalance"] = cfg.get("classBalance")
    report["model"] = "fullmarket_v3"
    report["featureContract"] = ck.get("featureContract")
    report["contractHash"] = ck.get("contractHash")
    report["architecture"] = ck.get("architecture")
    report["paramCount"] = ck.get("paramCount")
    report["params"] = ck.get("paramCount")
    report["reeval"] = {"ckpt": str(ckpt_path), "ckptVersion": ck.get("version"), "origReport": args.orig_report,
                        "note": "post-hoc re-evaluation; not a new training round; r4 weights unchanged", "coverageTest": covered_t, "coverageVal": covered_v}
    if args.orig_report:
        try:
            orig = json.loads(Path(args.orig_report).read_text(encoding="utf-8"))
            oo, no = orig.get("overall") or {}, report.get("overall") or {}
            checks = {"acc": [oo.get("acc"), no.get("acc")], "netMean": [oo.get("netMean"), no.get("netMean")],
                      "highConfAcc": [oo.get("highConfAcc"), no.get("highConfAcc")], "highConfCoverage": [oo.get("highConfCoverage"), no.get("highConfCoverage")],
                      "highConfSamples": [oo.get("highConfSamples"), no.get("highConfSamples")], "samples": [oo.get("samples"), no.get("samples")]}
            ok = all(abs(float(a) - float(b)) <= 1e-9 for a, b in checks.values() if a is not None and b is not None)
            report["reeval"]["matchesOriginal"] = bool(ok)
            report["reeval"]["originalVsReeval"] = checks
            print(f"[reeval] matchesOriginal={ok} {checks}", flush=True)
        except Exception as exc:  # noqa: BLE001
            report["reeval"]["origReportError"] = f"{type(exc).__name__}: {exc}"
    rep_path.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    FME.write_markdown_report(report, md_path)
    o = report["overall"]
    e20 = report["edgeVsAlwaysDown"]["highConf20"]
    print(f"[reeval] overall acc={o['acc']} netMean={o['netMean']} hc20={o['highConfAcc']}@{o['highConfCoverage']} n={o['highConfSamples']}", flush=True)
    print(f"[reeval] edge hc20 dAcc={e20['delta']['acc']:+.6f} CI95={e20['ci95']['acc']} dNet={e20['delta']['netMean']:+.8f} CI95={e20['ci95']['netMean']} | alwaysDown on hc20 acc={e20['alwaysDown']['acc']} net={e20['alwaysDown']['netMean']}", flush=True)
    print(f"[reeval] report -> {rep_path} (+ {md_path}) elapsed={timing['elapsedSec']}s (data {data_elapsed}s, predict {pred_elapsed}s)", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
