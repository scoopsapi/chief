# Receipts and the run fingerprint

Moved here from the README's "Chief's internals, for judges" section.

Receipts (`/r/<agent>/<run>?tx=<signature>`) lead with what was signed; "How this is verified" shows the fingerprints.
The fingerprint is sha256 of
`JSON.stringify({ id, wallet, startedAt, calls: calls.map(c => [c.id, c.path, c.status, c.at]), blocks, cardIds, headline })`,
and the signed transaction's memo carries `chief:v1 run=<run id> h=<first 16 hex>`.
