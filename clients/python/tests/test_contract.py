"""Checks the client against openapi/kisa-v1.yaml, so the two can't drift apart silently."""

from __future__ import annotations

import dataclasses
import datetime as dt
import inspect
import types
import typing
from pathlib import Path
from typing import Any

import pytest
import yaml

from kisa import (
    CLIENT_ERROR_CODES,
    ERROR_CODES,
    App,
    AsyncKisaClient,
    BatchResult,
    Bucket,
    CreateLinkInput,
    DailyVisits,
    ErrorCode,
    Key,
    KisaClient,
    KisaError,
    Link,
    LinkPage,
    Me,
    RewriteResult,
    SkippedLink,
    Stats,
    StatsOff,
    _core,
)

SPEC_PATH = Path(__file__).resolve().parents[1] / ".." / ".." / "openapi" / "kisa-v1.yaml"
LINK_ID = "lnk_a2b3c4d5e6f7"
SLUG = "a1b2"

Schema = dict[str, Any]

# Each model and where its schema lives: a component name, then property names
# ("[]" steps into an array's items).
MODELS: list[tuple[type[Any], tuple[str, ...]]] = [
    (Link, ("Link",)),
    (LinkPage, ("LinkPage",)),
    (Me, ("Me",)),
    (App, ("Me", "app")),
    (Key, ("Me", "key")),
    (BatchResult, ("BatchResult",)),
    (RewriteResult, ("RewriteResult",)),
    (SkippedLink, ("RewriteResult", "skipped", "[]")),
    (Stats, ("Stats",)),
    (Bucket, ("Bucket",)),
    (DailyVisits, ("Stats", "daily", "[]")),
    (StatsOff, ("StatsOff",)),
]
MODEL_IDS = [model.__name__ for model, _ in MODELS]


@pytest.fixture(scope="module")
def spec() -> Schema:
    with SPEC_PATH.open(encoding="utf-8") as f:
        loaded = yaml.safe_load(f)
    assert isinstance(loaded, dict)
    return loaded


def resolve(spec: Schema, node: Schema) -> Schema:
    while "$ref" in node:
        ref = node["$ref"]
        assert ref.startswith("#/"), ref
        target: Any = spec
        for part in ref[2:].split("/"):
            target = target[part]
        node = target
    return node


def locate(spec: Schema, path: tuple[str, ...]) -> Schema:
    node = resolve(spec, spec["components"]["schemas"][path[0]])
    for step in path[1:]:
        node = resolve(spec, node["items"] if step == "[]" else node["properties"][step])
    return node


def variants(spec: Schema, schema: Schema) -> list[Schema]:
    """The object shapes a schema allows: itself, or each oneOf branch."""
    if "oneOf" in schema:
        return [resolve(spec, v) for v in schema["oneOf"]]
    return [schema]


def properties(spec: Schema, schema: Schema) -> dict[str, Schema]:
    props: dict[str, Schema] = {}
    for variant in variants(spec, schema):
        props.update(variant.get("properties", {}))
    return props


def always_required(spec: Schema, schema: Schema) -> set[str]:
    sets = [set(v.get("required", [])) for v in variants(spec, schema)]
    return set.intersection(*sets)


def nullable(spec: Schema, prop: Schema) -> bool:
    prop = resolve(spec, prop)
    kind = prop.get("type")
    if kind == "null" or (isinstance(kind, list) and "null" in kind):
        return True
    return any(nullable(spec, v) for v in prop.get("oneOf", []) + prop.get("anyOf", []))


def wire_names(model: type[Any]) -> dict[str, str]:
    return {f.metadata.get("wire", f.name): f.name for f in dataclasses.fields(model)}


def python_types(hint: Any) -> set[Any]:
    """The non-None types a hint allows, with Literal[...] reduced to its value's type."""
    if typing.get_origin(hint) in (typing.Union, types.UnionType):
        return set().union(*(python_types(arg) for arg in typing.get_args(hint))) - {type(None)}
    if typing.get_origin(hint) is typing.Literal:
        return {type(value) for value in typing.get_args(hint)}
    if typing.get_origin(hint) is tuple:
        return {tuple}
    return {hint}


def expected_types(spec: Schema, prop: Schema) -> set[Any] | None:
    """Python types for a scalar or array property; None for nested objects."""
    prop = resolve(spec, prop)
    if "oneOf" in prop:
        found: set[Any] = set()
        for branch in prop["oneOf"]:
            branch_types = expected_types(spec, branch)
            if branch_types is None:
                return None
            found |= branch_types
        return found
    kinds = prop.get("type")
    if kinds is None:
        return None
    kinds = [kinds] if isinstance(kinds, str) else kinds
    found = set()
    for kind in kinds:
        if kind == "null":
            continue
        if kind == "object":
            return None
        if kind == "string":
            fmt = prop.get("format")
            formats: dict[str, type] = {"date-time": dt.datetime, "date": dt.date}
            found.add(formats.get(str(fmt), str))
        else:
            found.add({"integer": int, "boolean": bool, "array": tuple}[kind])
    return found


@pytest.mark.parametrize(("model", "path"), MODELS, ids=MODEL_IDS)
def test_model_fields_match_the_schema_properties(
    spec: Schema, model: type[Any], path: tuple[str, ...]
) -> None:
    schema = locate(spec, path)
    assert set(wire_names(model)) == set(properties(spec, schema))


@pytest.mark.parametrize(("model", "path"), MODELS, ids=MODEL_IDS)
def test_optional_fields_match_nullable_or_optional_properties(
    spec: Schema, model: type[Any], path: tuple[str, ...]
) -> None:
    schema = locate(spec, path)
    hints = typing.get_type_hints(model)
    required = always_required(spec, schema)
    for wire, attribute in wire_names(model).items():
        prop = properties(spec, schema)[wire]
        may_be_none = nullable(spec, prop) or wire not in required
        allows_none = type(None) in typing.get_args(hints[attribute])
        assert allows_none == may_be_none, f"{model.__name__}.{attribute}"


@pytest.mark.parametrize(("model", "path"), MODELS, ids=MODEL_IDS)
def test_scalar_field_types_match_the_schema(
    spec: Schema, model: type[Any], path: tuple[str, ...]
) -> None:
    schema = locate(spec, path)
    hints = typing.get_type_hints(model)
    for wire, attribute in wire_names(model).items():
        expected = expected_types(spec, properties(spec, schema)[wire])
        if expected is not None:
            assert python_types(hints[attribute]) == expected, f"{model.__name__}.{attribute}"


def test_create_link_input_matches_create_link(spec: Schema) -> None:
    schema = spec["components"]["schemas"]["CreateLink"]
    assert set(typing.get_type_hints(CreateLinkInput)) == set(schema["properties"])
    assert CreateLinkInput.__required_keys__ == frozenset(schema["required"])


def test_error_codes_match_the_spec(spec: Schema) -> None:
    codes = spec["components"]["schemas"]["ErrorCode"]["enum"]
    assert list(typing.get_args(ErrorCode)) == codes
    assert set(codes) == ERROR_CODES
    assert {"network", "timeout", "invalid_response"} == CLIENT_ERROR_CODES
    assert not CLIENT_ERROR_CODES & ERROR_CODES


def problem_properties(spec: Schema, schema: Schema) -> set[str]:
    """Property names of a problem schema, following $ref and allOf."""
    schema = resolve(spec, schema)
    names = set(schema.get("properties", {}))
    for part in schema.get("allOf", []):
        names |= problem_properties(spec, part)
    return names


@pytest.mark.parametrize(
    "where",
    [("Problem",), ("SlugTakenProblem",), ("BatchResult", "error")],
    ids=["Problem", "SlugTakenProblem", "BatchResult.error"],
)
def test_kisa_error_covers_the_problem_schemas(spec: Schema, where: tuple[str, ...]) -> None:
    schemas = spec["components"]["schemas"]
    if where[0] == "BatchResult":
        schema = properties(spec, resolve(spec, schemas["BatchResult"]))[where[1]]
    else:
        schema = schemas[where[0]]
    # `type` is always about:blank; it stays in `problem` with everything else.
    names = problem_properties(spec, schema) - {"type"}
    err = KisaError(code="internal")
    assert names <= set(vars(err)), names - set(vars(err))


def test_batch_errors_can_carry_the_existing_link(spec: Schema) -> None:
    error = properties(spec, resolve(spec, spec["components"]["schemas"]["BatchResult"]))["error"]
    assert "link" in problem_properties(spec, error)


# Every call the client can make, and the spec operation it implements.
CALLS: list[tuple[_core.Call[Any], str, str]] = [
    (_core.me(), "GET", "/v1/me"),
    (
        _core.create_link(
            "https://example.com/",
            SLUG,
            "2027-01-01T00:00:00Z",
            "n",
            True,
            "https://example.com/ios",
            "https://example.com/android",
        ),
        "POST",
        "/v1/links",
    ),
    (_core.create_links([{"url": "https://example.com/"}]), "POST", "/v1/links/batch"),
    (_core.list_links(10, "c", "https://example.com"), "GET", "/v1/links"),
    (_core.get_link(LINK_ID), "GET", "/v1/links/{id}"),
    (_core.get_link_by_slug(SLUG), "GET", "/v1/links/by-slug/{slug}"),
    (
        _core.update_link(
            LINK_ID, "https://example.com/", None, None, "https://example.com/ios", None
        ),
        "PATCH",
        "/v1/links/{id}",
    ),
    (_core.delete_link(LINK_ID), "DELETE", "/v1/links/{id}"),
    (
        _core.rewrite_origin("https://a.example", "https://b.example", LINK_ID),
        "POST",
        "/v1/links/rewrite-origin",
    ),
    (_core.stats(dt.date(2026, 12, 1), dt.date(2026, 12, 2), True), "GET", "/v1/stats"),
    (
        _core.link_stats(LINK_ID, dt.date(2026, 12, 1), dt.date(2026, 12, 2), True),
        "GET",
        "/v1/links/{id}/stats",
    ),
]


def operation(spec: Schema, method: str, template: str) -> Schema:
    op = spec["paths"][template][method.lower()]
    assert isinstance(op, dict)
    return op


def test_the_client_covers_every_operation(spec: Schema) -> None:
    methods = {"get", "post", "put", "patch", "delete"}
    in_spec = {
        (m.upper(), path) for path, item in spec["paths"].items() for m in item if m in methods
    }
    assert {(method, template) for _, method, template in CALLS} == in_spec


@pytest.mark.parametrize(("call", "method", "template"), CALLS, ids=[t for _, _, t in CALLS])
def test_calls_use_the_spec_path_parameters_and_body(
    spec: Schema, call: _core.Call[Any], method: str, template: str
) -> None:
    op = operation(spec, method, template)
    assert call.method == method
    assert call.path == template.format(id=LINK_ID, slug=SLUG)

    params = [resolve(spec, p) for p in spec["paths"][template].get("parameters", [])]
    params += [resolve(spec, p) for p in op.get("parameters", [])]
    query = {p["name"] for p in params if p["in"] == "query"}
    # Every call above passes every optional argument, so all query parameters appear.
    assert set(call.params or {}) == query

    if "requestBody" in op:
        body_schema = resolve(spec, op["requestBody"]["content"]["application/json"]["schema"])
        assert call.body is not None
        assert set(call.body) == set(body_schema["properties"])
    else:
        assert call.body is None


def public_methods(cls: type[Any]) -> dict[str, inspect.Signature]:
    return {
        name: inspect.signature(member)
        for name, member in inspect.getmembers(cls, inspect.isfunction)
        if not name.startswith("_") and name != "aclose"
    }


def test_the_async_client_mirrors_the_sync_client() -> None:
    sync = public_methods(KisaClient)
    asynchronous = public_methods(AsyncKisaClient)
    assert set(sync) == set(asynchronous)
    for name, signature in sync.items():
        assert list(signature.parameters) == list(asynchronous[name].parameters), name
        is_coroutine = inspect.iscoroutinefunction(getattr(AsyncKisaClient, name))
        is_async_generator = inspect.isasyncgenfunction(getattr(AsyncKisaClient, name))
        assert is_coroutine or is_async_generator, name
