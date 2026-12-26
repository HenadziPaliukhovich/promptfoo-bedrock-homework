#!/bin/sh
# Loads the model from Docker Hub instead of ollama.com, for networks that block
# the latter. Same model and quantization, separate build. Run in the project
# folder while "docker compose up" is running. Needs curl and sha256sum.
set -eu
repo=ai/qwen3 tag=4b-instruct-2507-q4_K_M
model="qwen3:$tag"
registry=https://registry-1.docker.io/v2/$repo

token=$(curl -fsS "https://auth.docker.io/token?service=registry.docker.io&scope=repository:$repo:pull" | sed 's/.*"token":"\([^"]*\)".*/\1/')
manifest=$(curl -fsS -H "Authorization: Bearer $token" \
  -H 'Accept: application/vnd.oci.image.manifest.v1+json' "$registry/manifests/$tag")
digest=$(printf %s "$manifest" | tr -d ' \n' | tr '{' '\n' | grep -E 'gguf|model\.weight' | sed -n 's/.*"digest":"sha256:\([0-9a-f]*\)".*/\1/p' | head -n 1)
[ -n "$digest" ] || { echo "There is no model file in $repo:$tag" >&2; exit 1; }

file=$(mktemp)
trap 'rm -f "$file"' EXIT
echo "Downloading 2.5 GB..."
curl -fL --retry 5 -H "Authorization: Bearer $token" -o "$file" "$registry/blobs/sha256:$digest"
echo "$digest  $file" | sha256sum -c -

docker compose exec -T ollama sh -c 'cat > /root/.ollama/import.gguf' < "$file"
docker compose exec -T ollama sh -c "cd /root/.ollama && echo 'FROM ./import.gguf' > import.txt && ollama create '$model' -f import.txt; result=\$?; rm import.gguf import.txt; exit \$result"
