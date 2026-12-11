# Security notes

## Dependency advisories

Transitive packages are pinned to patched releases through `overrides` in the
root `package.json` — see the comment block beside it for what each pin is for.
Those pins exist because the direct dependency (Express, or `ws` itself) hasn't
picked the fix up yet; drop a pin once its parent ships the same version or
newer.

The production image deletes npm after `npm ci` (see the Dockerfile). npm
vendors its own copies of `tar`, `undici` and `brace-expansion`, which a scanner
sees as part of the image even though nothing in the running container can
reach them — the container starts `node` directly and never shells out. The base
image also gets `apk upgrade` so Alpine patches published since the image was
cut are applied.

## Reporting

Found something? Open a private security advisory on the GitHub repository
rather than a public issue.
