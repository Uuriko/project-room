"""Run one synthetic Phase 0 Ask against a disposable preregistered T3 project."""

import argparse
import hashlib
import json
import os
import signal
import sqlite3
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path


def publish(directory, filename, content):
    with tempfile.NamedTemporaryFile(
        mode="w", dir=directory, delete=False
    ) as temporary:
        temporary.write(content)
    Path(temporary.name).replace(directory / filename)


def json_file(directory, name, data):
    publish(directory, name, json.dumps(data, indent=2) + "\n")


def native_turn(connection, title):
    return connection.execute(
        """
        SELECT t.thread_id, a.run_id, a.attempt_id,
               json_extract(e.payload_json,'$.nativeTurnRef.nativeId'),
               json_extract(e.payload_json,'$.startedAt')
          FROM orchestration_events e
          JOIN orchestration_v2_projection_run_attempts a
            ON a.attempt_id=json_extract(e.payload_json,'$.runAttemptId')
          JOIN orchestration_v2_projection_threads t ON t.thread_id=a.thread_id
         WHERE t.title=? AND e.event_type='provider-turn.updated'
           AND json_extract(e.payload_json,'$.nativeTurnRef.strength')='strong'
           AND json_extract(e.payload_json,'$.status')='running'
         ORDER BY e.sequence LIMIT 1""",
        (title,),
    ).fetchone()


def admit(connection, ask):
    """One durable admission and at most one upstream launch per copied Ask."""
    encoded = json.dumps(ask, sort_keys=True, separators=(",", ":")).encode()
    digest = hashlib.sha256(encoded).hexdigest()
    connection.execute("""CREATE TABLE IF NOT EXISTS admissions(
        ask_id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL,
        digest TEXT NOT NULL, saved_result TEXT)""")
    with connection:
        cursor = connection.execute(
            """INSERT INTO admissions(ask_id, request_id, digest)
            VALUES (?, ?, ?) ON CONFLICT(ask_id) DO NOTHING""",
            (ask["workItemId"], ask["requestEventId"], digest),
        )
        fresh = cursor.rowcount == 1
    prior_digest, saved = connection.execute(
        "SELECT digest, saved_result FROM admissions WHERE ask_id=?",
        (ask["workItemId"],),
    ).fetchone()
    if prior_digest != digest:
        raise ValueError("Recorded Ask differs from first admission")
    return fresh, json.loads(saved) if saved else None


def deliver(handoff, result):
    if result.get("interruption"):
        json_file(handoff, "interrupted.json", result["interruption"])
    else:
        json_file(handoff, "host-receipt.json", result["receipt"])
        publish(handoff, "result.diff", result["diff"])


def save_and_deliver(connection, handoff, title, result, drop):
    with connection:
        cursor = connection.execute(
            """UPDATE admissions SET saved_result=?
            WHERE ask_id=? AND saved_result IS NULL""",
            (json.dumps(result), title),
        )
        if cursor.rowcount != 1:
            raise RuntimeError("Unexpected second result")
    if not drop:
        deliver(handoff, result)


def interrupt_provider(connection, root, run_id):
    # Fixture has its own Host. Verify the target branch and active run before
    # signalling; never discover providers by a system-wide name search.
    marker = root / "phase0-test-only"
    temp_roots = (Path(tempfile.gettempdir()).resolve(), Path("/tmp").resolve())
    if not marker.is_file() or not any(
        root.is_relative_to(parent) for parent in temp_roots
    ):
        raise ValueError("Kill control requires a marked disposable /tmp Host")
    runtime = json.loads((root / "userdata/server-runtime.json").read_text())
    if runtime["host"] != "127.0.0.1":
        raise ValueError("Expected isolated loopback Host")
    active = connection.execute("""SELECT run_id FROM orchestration_v2_projection_runs
        WHERE status IN ('queued','preparing','starting','running','waiting')""").fetchall()
    if active != [(run_id,)]:
        raise ValueError("Expected exactly our one active run")
    processes = subprocess.check_output(["ps", "-axo", "pid=,ppid=,comm="], text=True)
    children = []
    for line in processes.splitlines():
        pid, parent, binary = line.strip().split(None, 2)
        if int(parent) == runtime["pid"] and Path(binary).name == "codex":
            children.append(int(pid))
    if len(children) != 1:
        raise ValueError("Expected exactly one Codex provider child of test Host")
    os.kill(children[0], signal.SIGKILL)


def main():
    parser = argparse.ArgumentParser()
    for name in ("binary", "host-data", "handoff", "project"):
        parser.add_argument("--" + name, type=Path, required=True)
    failure = parser.add_mutually_exclusive_group()
    failure.add_argument("--interrupt", action="store_true")
    failure.add_argument("--unregistered-project", action="store_true")
    parser.add_argument("--drop-delivery", action="store_true")
    args = parser.parse_args()
    handoff = args.handoff.resolve(strict=True)
    root = args.host_data.resolve(strict=True)
    deadline = time.monotonic() + 180
    while not (handoff / "ask.json").exists():
        if time.monotonic() >= deadline:
            raise TimeoutError("No synthetic Hub Ask")
        time.sleep(0.05)
    ask = json.loads((handoff / "ask.json").read_text())
    title = ask["workItemId"]
    if not title.startswith("phase0-"):
        raise ValueError("Expected synthetic Room Phase 0 Ask")
    prompt = f"{ask['goal']} {ask['settlement']} Only use the disposable worktree. Leave the change uncommitted."
    if args.interrupt:
        prompt = "Please wait for 45 seconds before starting. " + prompt
    project = (
        "00000000-0000-4000-a000-000000000000"
        if args.unregistered_project
        else args.project.resolve()
    )
    command = [
        args.binary.resolve(),
        "thread",
        "start",
        project,
        prompt,
        "--title",
        title,
        "--provider",
        "codex",
        "--model",
        "gpt-6.2-sol",
        "--worktree",
        "main",
        "--wait",
        "--json",
    ]
    state = root / "userdata/statev2.sqlite"
    environment = {**os.environ, "T3CODE_HOME": str(root)}
    ledger = sqlite3.connect(root / "room-ask-admissions.sqlite")
    with (
        sqlite3.connect(state.as_uri() + "?mode=ro", uri=True) as db,
        tempfile.TemporaryFile() as err,
    ):
        fresh, saved = admit(ledger, ask)
        if not fresh:
            if saved is None:
                raise RuntimeError(
                    "Ask already admitted; outcome unknown. No new provider launch."
                )
            deliver(handoff, saved)
            print(json.dumps({"redelivered": title, "newLaunch": False}))
            return
        if args.unregistered_project:
            rejected = subprocess.run(
                command,
                check=False,
                capture_output=True,
                text=True,
                env=environment,
                timeout=15,
            )
            if (
                rejected.returncode == 0
                or "No T3 Code project matches" not in rejected.stderr
            ):
                raise RuntimeError("Expected explicit T3 project preflight rejection")
            (threads,) = db.execute(
                "SELECT count(*) FROM orchestration_v2_projection_threads WHERE title=?",
                (title,),
            ).fetchone()
            if threads:
                raise RuntimeError("Preflight rejection unexpectedly created a thread")
            observed = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
            interruption = {
                "workItemId": title,
                "requestEventId": ask["requestEventId"],
                "classification": "failed_before_start",
                "providerStarted": False,
                "providerAttempts": 0,
                "threadId": None,
                "runId": None,
                "turnId": None,
                "durableFinalAnswers": 0,
                "hostStatusAfterKill": None,
                "failureReason": "unregistered project",
                "observedAt": observed,
            }
            save_and_deliver(
                ledger,
                handoff,
                title,
                {"interruption": interruption},
                args.drop_delivery,
            )
            return
        process = subprocess.Popen(
            command, env=environment, stdout=subprocess.PIPE, stderr=err, text=True
        )
        try:
            turn = native_turn(db, title)
            while turn is None:
                if time.monotonic() > deadline or process.poll() is not None:
                    raise RuntimeError(
                        "No verified native turn before process exit or timeout"
                    )
                time.sleep(0.05)
                turn = native_turn(db, title)
            thread_id, run_id, attempt_id, native_id, start = turn

            def instant(text):
                return datetime.fromisoformat(text.replace("Z", "+00:00"))

            latency = round(
                (instant(start) - instant(ask["recordedAt"])).total_seconds() * 1000
            )
            json_file(
                handoff, "started.json", {"workItemId": title, "startedAt": start}
            )
            if args.interrupt:
                interrupt_provider(db, root, run_id)
                # Wait a bounded time for the Host to observe the forced exit.
                # The durable attempt started, but it may have made external effects.
                stop_at = time.monotonic() + 15
                while time.monotonic() < stop_at and process.poll() is None:
                    time.sleep(0.1)
                (status,) = db.execute(
                    "SELECT status FROM orchestration_v2_projection_runs WHERE run_id=?",
                    (run_id,),
                ).fetchone()
                (replies,) = db.execute(
                    """SELECT count(*) FROM orchestration_v2_projection_messages
                    WHERE run_id=? AND role='assistant' AND streaming=0""",
                    (run_id,),
                ).fetchone()
                if status != "failed":
                    raise RuntimeError(
                        f"Host failed to record provider loss, state: {status}"
                    )
                if replies:
                    raise RuntimeError(
                        "Unexpected saved response after early interruption"
                    )
                (attempts,) = db.execute(
                    "SELECT count(*) FROM orchestration_v2_projection_run_attempts WHERE run_id=?",
                    (run_id,),
                ).fetchone()
                if attempts != 1:
                    raise RuntimeError("Unexpected number of provider attempts")
                interruption = {
                    "workItemId": title,
                    "classification": "outcome_unknown",
                    "requestEventId": ask["requestEventId"],
                    "providerAttempts": attempts,
                    "threadId": thread_id,
                    "runId": run_id,
                    "turnId": native_id,
                    "providerStarted": True,
                    "hostStatusAfterKill": status,
                    "durableFinalAnswers": replies,
                    "wakeToNativeTurnMs": latency,
                }
                save_and_deliver(
                    ledger,
                    handoff,
                    title,
                    {"interruption": interruption},
                    args.drop_delivery,
                )
                return
            output, _ = process.communicate(timeout=180)
            result = json.loads(output)
            assert (
                process.returncode == 0
                and result["status"] == "completed"
                and result["reply"]
            )
            assert (thread_id, run_id) == (result["threadId"], result["runId"])
            (worktree,) = db.execute(
                """SELECT json_extract(payload_json,'$.worktreePath')
                FROM orchestration_v2_projection_threads WHERE thread_id=? AND title=?""",
                (thread_id, title),
            ).fetchone()
            attempts = db.execute(
                "SELECT attempt_id FROM orchestration_v2_projection_run_attempts WHERE run_id=?",
                (run_id,),
            ).fetchall()
            assert attempts == [(attempt_id,)]
            diff = subprocess.check_output(
                ["git", "-C", worktree, "diff", "HEAD", "--", "fixture.txt"], text=True
            )
            assert diff.splitlines()[-2:] == ["-before", "+after"]
            receipt = {
                "askId": title,
                "requestEventId": ask["requestEventId"],
                "threadId": thread_id,
                "runId": run_id,
                "providerAttempts": len(attempts),
                "providerStatus": result["status"],
                "wakeAt": ask["recordedAt"],
                "nativeTurnStartedAt": start,
                "wakeToNativeTurnMs": latency,
                "diffSha256": hashlib.sha256(diff.encode()).hexdigest(),
            }
            save_and_deliver(
                ledger,
                handoff,
                title,
                {"receipt": receipt, "diff": diff},
                args.drop_delivery,
            )
            print(json.dumps(receipt))
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()


if __name__ == "__main__":
    main()
