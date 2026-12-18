# Installed application plugins

Applications register Python entry points in the `distra.apps` group. They are
trusted installed code and run in the current process with its operating-system
privileges; this interface is not a security sandbox. Discovery reads entry
point metadata only. Code loads only after an explicit `run_app` invocation.

```toml
[project.entry-points."distra.apps"]
hello = "distra_tiny_app:run"
```

The callable receives `(context, payload)`. Payloads and returned values must
be JSON serializable. The context provides `actor`, `read_document(id)`,
`write_document(id, content)`, `search(query, limit=30)`, and `operations()`.
Document reads and writes enforce the kernel's actor permissions. Plugin names
must be unique; ambiguous registrations fail closed. There is no automatic
plugin execution during startup or listing.

The installed example searches documents visible to the caller.

```sh
python -m pip install ./examples/tiny_app
distra apps
distra --root ./world --actor eda app hello --payload '{"query":"rapor"}'
```

Use `context.complete_task(board_id, card_id, result)` to submit a result under the
same board permissions as the CLI. This actor represents the trusted local caller.
