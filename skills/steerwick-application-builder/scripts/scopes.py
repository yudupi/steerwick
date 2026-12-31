"""Resolve Steerwick grants offline from operation IDs in a JSON OpenAPI file."""

import argparse
import json
import re
from pathlib import Path


def grants(spec, names):
    operations = {}
    for path, handlers in spec["paths"].items():
        for method, operation in handlers.items():
            if method not in {"get", "post", "put", "patch", "delete"}:
                continue
            name = operation.get("operationId")
            if name in operations:
                raise ValueError("Duplicate operation ID")
            operations[name] = (method, path, operation.get("x-required-scope"))

    result = set()
    for name in names:
        if name not in operations:
            raise ValueError(f"Unknown operation ID {name}")
        method, path, scopes = operations[name]
        if (method, path, scopes) == ("get", "/health", None):
            continue
        if isinstance(scopes, str):
            scopes = [scopes]
        if not isinstance(scopes, list) or not scopes:
            raise ValueError(f"Missing scopes for {name}")
        for scope in scopes:
            if scope == "owner":
                raise ValueError(f"{name} is reserved for the owner")
            if not isinstance(scope, str) or not re.fullmatch(r"[a-z]+:[a-z]+", scope):
                raise ValueError(f"Invalid scope for {name}")
            result.add(scope)
    return sorted(result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("spec", type=Path, help="Steerwick openapi.json")
    parser.add_argument("operations", nargs="+", help="operationId values from the spec")
    args = parser.parse_args()
    try:
        required = grants(json.loads(args.spec.read_text(encoding="utf-8")), args.operations)
    except (OSError, ValueError, KeyError, AttributeError, TypeError) as error:
        parser.error(str(error))
    print(",".join(required) if required else "Public health check only. No token required.")
