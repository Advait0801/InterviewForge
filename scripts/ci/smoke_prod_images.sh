#!/usr/bin/env bash
# Smoke-test the production images: contents first, then each one boots and answers.
#
# Run by the `docker` job in .github/workflows/ci.yml after it builds the images,
# and runnable locally against images built the same way:
#
#   for s in backend ai-service code-runner web; do
#     docker build -f ${s}/Dockerfile.prod -t "interviewforge-${s}:ci" ${s}   # braces: zsh reads $s:c as a modifier
#   done
#   bash scripts/ci/smoke_prod_images.sh
#
# Each service boots with no database, vector store or API keys. The point is that
# the image is complete and starts, not that the stack works (verify_*.py do that).
set -uo pipefail

TAG="${IMAGE_TAG:-ci}"
failures=0

pass() { echo "PASS  $*"; }
fail() {
  echo "FAIL  $*"
  # Under Actions, also raise an annotation so the reason shows on the PR's checks
  # summary instead of only in the job log.
  [ -n "${GITHUB_ACTIONS:-}" ] && echo "::error title=prod image smoke test::$*"
  failures=$((failures + 1))
}

img() { echo "interviewforge-$1:$TAG"; }

# Run a shell snippet inside an image, bypassing its CMD.
in_image() { docker run --rm --entrypoint sh "$(img "$1")" -c "$2"; }

# Every check below reads as "the image is wrong" when it fails, so a missing image
# would produce a page of misleading failures. Stop instead.
for svc in backend ai-service code-runner web; do
  if ! docker image inspect "$(img "$svc")" >/dev/null 2>&1; then
    echo "ERROR: image $(img "$svc") not found -- build it first (see the header)."
    exit 2
  fi
done

# --- Contents ---------------------------------------------------------------

# No image may carry a .env: runtime config comes from env_file. The ai-service
# image used to ship its provider API keys this way (D-054).
for svc in backend ai-service code-runner web; do
  if in_image "$svc" 'test ! -e /app/.env'; then
    pass "$svc: no /app/.env in image"
  else
    fail "$svc: /app/.env is baked into the image"
  fi
done

# The seed script reads these from the image. A missing editorials file used to be
# silent: it seeded all 150 problems with no editorial (D-054).
for f in leetcode_problems.json problem_hints.json problem_editorials.json starter_templates.json; do
  if in_image backend "test -s /app/$f"; then
    pass "backend: $f present"
  else
    fail "backend: $f missing from image"
  fi
done

# Served at /api/openapi.json; without it that route 500s (D-062).
if in_image backend "test -s /app/openapi/openapi.yaml"; then
  pass "backend: openapi/openapi.yaml present"
else
  fail "backend: openapi/openapi.yaml missing from image"
fi

# The custom-test-case oracle (Group C, Phase 7): Run with custom inputs reads the
# problem's Python reference solution at runtime.
if in_image backend "test -s /app/reference_solutions/two-sum/solution.py && test \$(ls /app/reference_solutions | wc -l) -eq 150"; then
  pass "backend: reference_solutions present (150 problems)"
else
  fail "backend: reference_solutions missing or incomplete"
fi

# The multi-file projects: every one loads through the compiled service, with its tests.
if docker run --rm --entrypoint node "$(img backend)" -e "
    const p = require('/app/dist/services/ai-round-projects');
    const slugs = p.listProjects();
    if (!slugs.length) process.exit(1);
    for (const s of slugs) {
      const project = p.loadProject(s);
      for (const suite of ['visible', 'hidden']) {
        const run = p.buildProjectRun(project, p.referenceEdits(project, project.parts.at(-1).id), suite);
        if (!run.tests.length || !run.testFiles.length || !run.baseFiles.length) process.exit(1);
      }
    }" >/dev/null 2>&1; then
  pass "backend: ai_round_projects load"
else
  fail "backend: ai_round_projects missing or don't load in the image"
fi

# Reading JavaScript for the grader needs its parser at runtime, not only in the tests (D-085).
if docker run --rm --entrypoint node "$(img backend)" -e "
    const { withoutProse } = require('/app/dist/services/without-prose');
    process.exit(withoutProse('x = {} / 2 // some words', 'javascript') === 'x = {} / 2 // [comment: 2 words]' ? 0 : 1);" >/dev/null 2>&1; then
  pass "backend: JavaScript changes are read by the parser"
else
  fail "backend: the JavaScript parser is missing from the image"
fi

# Every language's harness must be generatable inside the image. The Python and
# JavaScript ones are files tsc doesn't copy; the image shipped without them, so
# every Python run would have failed in production, and /health never noticed.
for lang in python3 c cpp java javascript go rust; do
  if docker run --rm --entrypoint node "$(img code-runner)" -e "
      const meta = require('/app/dist/problem-meta').PROBLEM_META['two-sum'];
      require('/app/dist/harness-gen').generateCode('$lang', '', meta);" >/dev/null 2>&1; then
    pass "code-runner: $lang harness generates"
  else
    fail "code-runner: $lang harness can't be generated in the image"
  fi
done

for lang in python3 javascript; do
  if docker run --rm --entrypoint node "$(img code-runner)" -e "
      require('/app/dist/project-runner').projectArchive({ language: '$lang', baseFiles: [], edits: [], testFiles: [], tests: [], detail: true });" >/dev/null 2>&1; then
    pass "code-runner: $lang project harness loads"
  else
    fail "code-runner: $lang project harness missing from the image"
  fi
done

for f in tests .pytest_cache .corpus_cache; do
  if in_image ai-service "test ! -e /app/$f"; then
    pass "ai-service: $f excluded"
  else
    fail "ai-service: $f is in the image"
  fi
done

# --- Boot -------------------------------------------------------------------

# boot <service> <container-port> <url-path> [docker run args...]
boot() {
  local svc=$1 port=$2 url_path=$3
  shift 3
  local name="smoke-$svc" code="" i
  docker rm -f "$name" >/dev/null 2>&1
  if ! docker run -d --name "$name" -p "127.0.0.1::$port" "$@" "$(img "$svc")" >/dev/null; then
    fail "$svc: container failed to start"
    return
  fi
  local host_port
  host_port=$(docker port "$name" "$port/tcp" | head -n1 | awk -F: '{print $NF}')
  for i in $(seq 1 60); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${host_port}${url_path}" || true)
    [ "$code" = "200" ] && break
    # Exited already: waiting out the full minute would only hide the reason.
    [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" = "true" ] || break
    sleep 1
  done
  if [ "$code" = "200" ]; then
    pass "$svc: GET $url_path -> 200 after ${i}s"
  else
    fail "$svc: GET $url_path -> '${code}' after ${i}s"
    docker logs "$name" 2>&1 | tail -n 20
  fi
  docker rm -f "$name" >/dev/null 2>&1
}

boot backend 4000 /health -e JWT_SECRET="$(openssl rand -hex 32)"
# Reads the spec off disk with no database: proves the file is where dist/ looks for it.
boot backend 4000 /api/openapi.json -e JWT_SECRET="$(openssl rand -hex 32)"
boot ai-service 8000 /health
boot code-runner 5000 /health
boot web 3000 /

# D-053: the backend must refuse to start without a signing secret, not fall back.
docker run --rm "$(img backend)" >/dev/null 2>&1
status=$?
if [ "$status" = "1" ]; then
  pass "backend: exits 1 with no JWT_SECRET"
else
  fail "backend: exit status $status with no JWT_SECRET (expected 1)"
fi

echo
if [ "$failures" -gt 0 ]; then
  echo "RESULT: $failures check(s) failed"
  exit 1
fi
echo "RESULT: all checks passed"
