// Writes this crate's types, calls and test samples from the TypeScript they mirror:
//   src/types.rs, src/calls.rs, tests/calls.rs, tests/types.rs, tests/fixtures/*.json
// Run `node gen/wire.mjs` after changing src/shared or src/preload.ts; `--check` only says whether they are up to date.
//
// Types come from every parameter, answer and event of KleinApi, followed through src/shared and @klein-kit.
// The expected arguments of each call come from running the real preload.ts against a recording ipcRenderer.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const crate = dirname(dirname(fileURLToPath(import.meta.url)));
const klein = join(crate, "../../..");
const require = createRequire(join(klein, "package.json"));
const { API, SymbolFlags, TypeFlags } = await import(require.resolve("typescript/sync"));
const { SyntaxKind } = await import(require.resolve("typescript/ast"));

const api = new API({ cwd: klein });
const project = api.createSnapshot({ openProjects: [join(klein, "tsconfig.json")] }).getProjects()[0];
const checker = project.checker;
const source = (path) => project.program.getSourceFile(join(klein, path));
const kind = (node) => SyntaxKind[node.kind];

// ---- Names ------------------------------------------------------------------------------

const KEYWORDS = new Set("as async await break const continue dyn else enum extern false final fn for gen if impl in let loop match mod move mut override priv pub ref return static struct trait true try type typeof unsafe use virtual where while yield abstract become box do macro unsized".split(" "));
const words = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean);
const pascal = (name) => {
  const text = words(name).map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase()).join("");
  return /^[0-9]/.test(text) ? `N${text}` : text || "Empty";
};
const bare = (name) => words(name).map((word) => word.toLowerCase()).join("_");
const snake = (name) => (KEYWORDS.has(bare(name)) ? `r#${bare(name)}` : bare(name));
/** What serde's camelCase makes of a field. */
const camel = (field) => field.replace(/_(.)/g, (_, char) => char.toUpperCase());
const singular = (name) => (name.endsWith("ies") ? `${name.slice(0, -3)}y` : /[^s]s$/.test(name) ? name.slice(0, -1) : name);

/** Names taken twice in the TypeScript: the one from this file goes by another name. */
const RENAMED = {
  "computer/dist/service.d.ts:ComputerPrompt": "ServicePrompt",
  "computer/dist/browser-sites.d.ts:SiteAccess": "BrowserSiteAccess",
};
const taken = new Map();
function claim(wanted, key) {
  if (["String", "Vec", "Option", "Box", "Map", "Value", "Bytes", "ById"].includes(wanted)) wanted += "Item";
  for (let name = wanted, n = 2; ; name = `${wanted}${n++}`) {
    if (!taken.has(name) || taken.get(name) === key) {
      taken.set(name, key);
      return name;
    }
  }
}

// ---- TypeScript to a small description --------------------------------------------------

const STR = { k: "str" }, NUM = { k: "num" }, BOOL = { k: "bool" }, ANY = { k: "any" }, VOID = { k: "void" }, BYTES = { k: "bytes" };
const list = (of) => ({ k: "list", of });
const map = (of) => ({ k: "map", of });
const nullable = (of) => (of.k === "null" ? of : { k: "null", of });
const named = (name) => ({ k: "name", name });

/** name -> { shape: "struct" | "words" | "union" | "alias", ... } */
const types = new Map();
const byKey = new Map();

const fileOf = (node) => {
  while (node.parent) node = node.parent;
  return node.fileName;
};
const shortFile = (path) => path.replace(/^.*\/@klein-kit\//, "").replace(`${klein}/src/`, "");
const isOptional = (member) => kind(member.postfixToken ?? member.questionToken ?? member) === "QuestionToken";
const keyOf = (node) => `${fileOf(node)}:${node.pos}`;

function doc(symbol) {
  return symbol?.getDocumentationComment(checker)?.trim() || undefined;
}

function reserve(key, wanted) {
  const name = claim(wanted, key);
  byKey.set(key, name);
  return name;
}

function fromNode(node, ctx) {
  switch (kind(node)) {
    case "StringKeyword": case "TemplateLiteralType": return STR;
    case "NumberKeyword": return NUM;
    case "BooleanKeyword": return BOOL;
    case "UnknownKeyword": case "AnyKeyword": case "ObjectKeyword": return ANY;
    case "VoidKeyword": case "UndefinedKeyword": return VOID;
    case "ParenthesizedType": return fromNode(node.type, ctx);
    case "TypeOperator": return fromNode(node.type, ctx);
    case "ArrayType": return list(fromNode(node.elementType, singular(ctx)));
    case "LiteralType": return fromType(checker.getTypeFromTypeNode(node), ctx);
    case "TypeLiteral": return literalObject(node, ctx);
    case "UnionType": return union(node, ctx);
    case "IntersectionType": return intersection(node, ctx);
    case "ImportType": return reference(node, node.qualifier, ctx);
    case "TypeReference": return reference(node, node.typeName, ctx);
    default: return fromType(checker.getTypeFromTypeNode(node), ctx);
  }
}

/** `AgentEvent & { asyncQuestion?: … }`: every shape of the union gets the field, rather than a second union of them. */
function intersection(node, ctx) {
  const [first, second] = node.types;
  if (node.types.length === 2 && kind(first) === "TypeReference" && !first.typeArguments && kind(second) === "TypeLiteral" && second.members.every(isOptional)) {
    const made = fromNode(first, ctx);
    const entry = made.k === "name" ? types.get(made.name) : undefined;
    if (entry?.shape === "union") {
      for (const member of entry.members) for (const extra of second.members) {
        const fields = types.get(member.of.name).fields;
        if (!fields.some((field) => field.name === extra.name.text)) fields.push({ name: extra.name.text, of: fromNode(extra.type, `${made.name}${pascal(extra.name.text)}`), optional: true });
      }
      return made;
    }
  }
  return fromType(checker.getTypeFromTypeNode(node), ctx);
}

function reference(node, name, ctx) {
  let symbol = checker.getSymbolAtLocation(name.right ?? name);
  if (symbol && symbol.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.declarations[0]?.resolve(project);
  const args = node.typeArguments ?? [];
  switch (symbol?.name) {
    case "Array": case "ReadonlyArray": case "Set": return list(fromNode(args[0], singular(ctx)));
    case "Promise": return fromNode(args[0], ctx);
    case "Uint8Array": case "ArrayBuffer": case "Buffer": return BYTES;
    case "Map": return { k: "byId", of: fromNode(args[1], ctx) };
    case "Platform": return STR;
    case "File": return STR;
    case "Record":
      if (kind(args[1]) === "NeverKeyword") return ANY;
      return map(fromNode(args[1], ctx));
    case "Partial":
      if (args[0].typeName?.text === "Record") return fromNode(args[0], ctx);
  }
  if (!declaration || /\/typescript\/|\/lib\.[a-z0-9.]+\.d\.ts$|@typescript/.test(fileOf(declaration)) || args.length > 0) {
    return fromType(checker.getTypeFromTypeNode(node), ctx);
  }
  return fromDeclaration(symbol, declaration);
}

function fromDeclaration(symbol, declaration) {
  const key = keyOf(declaration);
  const file = shortFile(fileOf(declaration));
  const wanted = RENAMED[`${file}:${symbol.name}`] ?? pascal(symbol.name);
  if (byKey.has(key)) return named(byKey.get(key));
  if (kind(declaration) === "InterfaceDeclaration") {
    const name = reserve(key, wanted);
    struct(name, checker.getDeclaredTypeOfSymbol(symbol), file, doc(symbol));
    return named(name);
  }
  if (kind(declaration) !== "TypeAliasDeclaration") throw new Error(`${symbol.name}: ${kind(declaration)}`);
  if (["IndexedAccessType", "TypeReference", "ImportType"].includes(kind(declaration.type))) {
    // `type X = Parameters<…>[0]` is often X under the same name somewhere else.
    const through = fromNode(declaration.type, wanted);
    if (through.k === "name" && through.name === wanted) {
      byKey.set(key, wanted);
      return through;
    }
  }
  const name = reserve(key, wanted);
  const made = fromNode(declaration.type, name);
  const own = made.k === "name" && made.name === name ? types.get(name) : undefined;
  if (own) {
    own.doc ??= doc(symbol);
    own.file = file;
    return made;
  }
  // `type X = Y` and `type X = string` keep their name.
  if (!types.has(name)) types.set(name, { shape: "alias", of: made, file, doc: doc(symbol) });
  return named(name);
}

function literalObject(node, ctx) {
  const key = keyOf(node);
  if (byKey.has(key)) return named(byKey.get(key));
  const type = checker.getTypeFromTypeNode(node);
  const indexed = type.getStringIndexType();
  if (checker.getPropertiesOfType(type).length === 0) return indexed ? map(fromType(indexed, ctx)) : ANY;
  const name = types.has(ctx) ? claim(ctx, key) : claimFor(ctx, key);
  byKey.set(key, name);
  struct(name, type, shortFile(fileOf(node)));
  return named(name);
}

/** The context's own name when an alias reserved it for this very node, else a free one. */
function claimFor(ctx, key) {
  for (const [other, name] of byKey) if (name === ctx && !types.has(ctx)) { taken.set(ctx, key); void other; return ctx; }
  return claim(ctx, key);
}

const isNullish = (node) => kind(node) === "UndefinedKeyword" || (kind(node) === "LiteralType" && kind(node.literal) === "NullKeyword");

function union(node, ctx) {
  const members = node.types.filter((member) => !isNullish(member));
  const wrap = (made) => (members.length < node.types.length ? nullable(made) : made);
  if (members.length === 1) return wrap(fromNode(members[0], ctx));
  const type = checker.getTypeFromTypeNode(node);
  const parts = (type.isUnionType() ? type.getTypes() : [type]).filter((part) => !(part.flags & (TypeFlags.Null | TypeFlags.Undefined)));
  if (parts.every((part) => part.flags & TypeFlags.StringLiteral)) return wrap(wordList(literalsInOrder(members, parts), ctx, keyOf(node), shortFile(fileOf(node))));
  if (parts.every((part) => part.flags & (TypeFlags.String | TypeFlags.StringLiteral))) return wrap(STR);
  if (parts.every((part) => part.flags & TypeFlags.NumberLike)) return wrap(NUM);
  if (parts.every((part) => part.flags & TypeFlags.BooleanLike)) return wrap(BOOL);
  const name = claimFor(ctx, keyOf(node));
  const entry = { shape: "union", members: [], file: shortFile(fileOf(node)) };
  types.set(name, entry);
  for (const [index, member] of members.entries()) {
    let hint = variantHint(member, index);
    if (entry.members.some((other) => other.hint === hint) && kind(member) === "TypeLiteral") hint += pascal(member.members.at(-1).name.text);
    entry.members.push({ hint, of: fromNode(member, `${name}${hint}`) });
  }
  return wrap(named(name));
}

/** In the order they are written, which the checker does not keep. */
function literalsInOrder(members, parts) {
  const values = new Set(parts.map((part) => part.value));
  const written = members.flatMap((member) => (kind(member) === "LiteralType" ? [member.literal.text] : []));
  return [...new Set([...written, ...values])].filter((value) => values.has(value));
}

function variantHint(node, index) {
  if (kind(node) === "TypeReference" && !node.typeArguments) return pascal((node.typeName.right ?? node.typeName).text);
  if (kind(node) === "TypeLiteral") {
    for (const member of node.members) {
      if (isOptional(member) || !member.type) continue;
      const type = checker.getTypeFromTypeNode(member.type);
      if (type.isStringLiteralType()) return pascal(type.value);
      if (type.isBooleanLiteralType?.()) return `${pascal(member.name.text)}${pascal(String(checker.typeToString(type)))}`;
      if (kind(member.type) === "UnionType" && type.isUnionType() && type.getTypes().every((part) => part.isStringLiteralType())) {
        return literalsInOrder(member.type.types, type.getTypes()).slice(0, 3).map(pascal).join("Or");
      }
    }
    return node.members.filter((member) => !isOptional(member)).map((member) => pascal(member.name.text)).slice(0, 2).join("");
  }
  const plain = { StringKeyword: "Text", NumberKeyword: "Number", BooleanKeyword: "Flag", ArrayType: "List" }[kind(node)];
  if (plain) return plain;
  const [hint] = shapeHints([checker.getTypeFromTypeNode(node)]);
  return hint === "Shape1" ? `Shape${index + 1}` : hint;
}

function wordList(values, ctx, key, file) {
  if (byKey.has(key)) return named(byKey.get(key));
  const name = claimFor(ctx, key);
  if (!byKey.has(key)) byKey.set(key, name);
  types.set(name, { shape: "words", values, file });
  return named(name);
}

/** What to call the shapes of a union nobody named: by their literal, or by what only they have. */
function shapeHints(parts) {
  const fields = parts.map((part) => checker.getPropertiesOfType(part).filter((property) => !(property.flags & SymbolFlags.Optional)));
  return fields.map((own, index) => {
    for (const property of own) {
      const type = checker.getTypeOfSymbol(property);
      if (type.isStringLiteralType()) return pascal(type.value);
    }
    const only = own.filter((property) => fields.some((other) => !other.some((candidate) => candidate.name === property.name)));
    return only.slice(0, 2).map((property) => pascal(property.name)).join("") || `Shape${index + 1}`;
  });
}

/** Only where there is no written type to follow: `Omit`, `X["y"]`, `ReturnType<…>`. */
function fromType(type, ctx) {
  if (type.flags & TypeFlags.StringLiteral) return wordList([type.value], ctx, `literal:${ctx}`, "");
  if (type.flags & TypeFlags.StringLike) return STR;
  if (type.flags & TypeFlags.NumberLike) return NUM;
  if (type.flags & TypeFlags.BooleanLike) return BOOL;
  if (type.flags & (TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Null)) return VOID;
  if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never)) return ANY;
  const alias = type.getAliasSymbol();
  const aliased = alias?.declarations[0]?.resolve(project);
  if (aliased && type.getAliasTypeArguments().length === 0 && !byKey.has(`open:${keyOf(aliased)}`) && !aliased.typeParameters && !/@typescript/.test(fileOf(aliased))) {
    byKey.set(`open:${keyOf(aliased)}`, "");
    const made = fromDeclaration(alias, aliased);
    byKey.delete(`open:${keyOf(aliased)}`);
    return made;
  }
  if (type.isUnionType()) {
    const parts = type.getTypes().filter((part) => !(part.flags & (TypeFlags.Null | TypeFlags.Undefined)));
    const wrap = (made) => (parts.length < type.getTypes().length ? nullable(made) : made);
    if (parts.length === 1) return wrap(fromType(parts[0], ctx));
    if (parts.every((part) => part.flags & TypeFlags.StringLiteral)) return wrap(wordList(parts.map((part) => part.value), ctx, `type:${type.id}`, ""));
    if (parts.every((part) => part.flags & TypeFlags.NumberLike)) return wrap(NUM);
    if (parts.every((part) => part.flags & TypeFlags.BooleanLike)) return wrap(BOOL);
    const key = `type:${type.id}`;
    if (byKey.has(key)) return wrap(named(byKey.get(key)));
    const name = claimFor(ctx, key);
    byKey.set(key, name);
    const entry = { shape: "union", members: [], file: "" };
    types.set(name, entry);
    const hints = shapeHints(parts);
    for (const [index, part] of parts.entries()) entry.members.push({ hint: hints[index], of: fromType(part, `${name}${hints[index]}`) });
    return wrap(named(name));
  }
  if (checker.isArrayLikeType(type)) return list(fromType(checker.getTypeArguments(type)[0], singular(ctx)));
  const symbol = type.getSymbol();
  const declaration = symbol?.declarations[0]?.resolve(project);
  if (["Uint8Array", "ArrayBuffer"].includes(symbol?.name)) return BYTES;
  if (declaration && kind(declaration) === "InterfaceDeclaration") return fromDeclaration(symbol, declaration);
  if (declaration && kind(declaration) === "TypeLiteral") return literalObject(declaration, ctx);
  const properties = checker.getPropertiesOfType(type);
  const indexed = type.getStringIndexType();
  if (properties.length === 0) return indexed ? map(fromType(indexed, ctx)) : ANY;
  const key = `type:${type.id}`;
  if (byKey.has(key)) return named(byKey.get(key));
  const name = claimFor(ctx, key);
  byKey.set(key, name);
  struct(name, type, "");
  return named(name);
}

const isFunction = (type) => type.getCallSignatures().length > 0;

function struct(name, type, file, docs) {
  const entry = { shape: "struct", fields: [], file, doc: docs };
  types.set(name, entry);
  if (type.getStringIndexType()) entry.rest = true;
  for (const property of checker.getPropertiesOfType(type)) {
    const declared = property.declarations.length === 1 ? property.declarations[0].resolve(project) : undefined;
    const full = checker.getTypeOfSymbol(property);
    if (isFunction(full) || isFunction(full.getNonNullableType())) continue;
    const ctx = `${name}${pascal(property.name)}`;
    const node = declared?.type;
    const literal = full.isStringLiteralType() ? full.value : undefined;
    let of = literal === undefined ? (node ? fromNode(node, ctx) : fromType(full, ctx)) : undefined;
    const optional = Boolean(property.flags & SymbolFlags.Optional);
    let absent = optional;
    if (of?.k === "null" && !acceptsNull(full)) {
      of = of.of;
      absent = true;
    }
    entry.fields.push({ name: property.name, of, literal, optional: absent, doc: doc(property), choices: choices(full) });
  }
}

function acceptsNull(type) {
  return type.isUnionType() && type.getTypes().some((part) => part.flags & TypeFlags.Null);
}

/** The literals a field can be, when it is nothing else: what tells a union's shapes apart. */
function choices(type) {
  const parts = type.isUnionType() ? type.getTypes() : [type];
  if (parts.every((part) => part.isStringLiteralType())) return parts.map((part) => part.value);
  if (parts.length === 1 && parts[0].isBooleanLiteralType?.()) return [checker.typeToString(parts[0])];
  return undefined;
}

// ---- KleinApi and preload.ts ------------------------------------------------------------

/** Argument expressions of preload.ts that are more than names, in Rust. */
const SPECIAL = {
  transcribe: { skip: true }, onSnapshot: { skip: true }, onFlush: { skip: true },
  "machines.call": { skip: true },
};

const ipc = source("src/shared/ipc.ts");
const apiDeclaration = ipc.statements.find((statement) => statement.name?.text === "KleinApi");
const preload = source("src/preload.ts");
const calls = [];

function apiMembers(type, prefix, out = new Map()) {
  for (const property of checker.getPropertiesOfType(type)) {
    const declared = property.valueDeclaration.resolve(project);
    const full = checker.getTypeOfSymbol(property);
    const path = `${prefix}${property.name}`;
    if (declared.type && kind(declared) === "PropertySignature" && !isFunction(full)) apiMembers(full, `${path}.`, out);
    else out.set(path, { declared, doc: doc(property) });
  }
  return out;
}
const members = apiMembers(checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(apiDeclaration.name)), "");

const text = (node) => preload.text.slice(node.pos, node.end).trim();
function findCalls(node, out = []) {
  if (kind(node) === "CallExpression") {
    const callee = text(node.expression).replace(/<.*$/s, "");
    if (["invoke", "subscribe", "ipcRenderer.send"].includes(callee)) out.push({ callee, node });
  }
  node.forEachChild((child) => { findCalls(child, out); });
  return out;
}
function walkPreload(object, prefix) {
  for (const property of object.properties) {
    const path = `${prefix}${property.name.text}`;
    const value = property.initializer;
    if (kind(value) === "ObjectLiteralExpression") { walkPreload(value, `${path}.`); continue; }
    const member = members.get(path);
    if (!member) throw new Error(`preload.ts has ${path}, which KleinApi does not`);
    const found = findCalls(value);
    const main = found.find((call) => call.callee === "subscribe") ?? found[0];
    const does = { invoke: "call", subscribe: "event", "ipcRenderer.send": "send" }[main.callee];
    calls.push({ path, rust: bare(path), does, channel: main.node.arguments[0].text, node: main.node, arrow: value, member });
  }
}
const apiObject = preload.statements.flatMap((statement) => statement.declarationList?.declarations ?? []).find((declaration) => declaration.name.text === "api");
walkPreload(apiObject.initializer, "");
for (const path of members.keys()) if (!calls.some((call) => call.path === path)) throw new Error(`preload.ts lacks ${path}`);

for (const call of calls) {
  const declared = call.member.declared;
  const signature = declared.parameters ? declared : declared.type;
  const ctx = pascal(call.path);
  if (SPECIAL[call.path]?.skip) continue;
  if (call.does === "event") {
    const listener = signature.parameters[0].type;
    call.payload = fromNode(listener.parameters[0].type, `${ctx}Event`);
    continue;
  }
  call.params = signature.parameters.map((parameter) => {
    let of = fromNode(parameter.type, `${ctx}${pascal(parameter.name.text)}`);
    let optional = parameter.questionToken !== undefined;
    if (of.k === "null" && !acceptsNull(checker.getTypeFromTypeNode(parameter.type))) { of = of.of; optional = true; }
    return { name: parameter.name.text, of, optional };
  });
  if (call.does === "call") call.answer = fromNode(signature.type, `${ctx}Answer`);
}

const machineCalls = [];
{
  const declaration = source("src/shared/machines.ts").statements.find((statement) => statement.name?.text === "MachineCalls");
  const type = checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(declaration.name));
  for (const property of checker.getPropertiesOfType(type)) {
    const shape = checker.getTypeOfSymbol(property);
    const part = (name) => {
      const symbol = checker.getPropertyOfType(shape, name);
      const node = symbol.valueDeclaration?.resolve(project)?.type;
      const ctx = `Machine${pascal(property.name)}${name === "params" ? "Params" : "Result"}`;
      return node ? fromNode(node, ctx) : fromType(checker.getTypeOfSymbol(symbol), ctx);
    };
    machineCalls.push({ action: property.name, params: part("params"), answer: part("result"), doc: doc(property) });
  }
}
// The window's tabs, which onSnapshot asks for. Nothing else names them.
fromNode(apiDeclaration.members.find((member) => member.name.text === "onSnapshot").parameters[0].type.type, "Tab");

// ---- Unions: what tells their shapes apart ----------------------------------------------

const resolve = (of) => {
  while (of.k === "name" && types.get(of.name).shape === "alias") of = types.get(of.name).of;
  return of;
};
const entryOf = (of) => { const end = resolve(of); return end.k === "name" ? types.get(end.name) : undefined; };
for (const entry of types.values()) {
  if (entry.shape !== "union") continue;
  const objects = entry.members.map((member) => entryOf(member.of)).filter((member) => member?.shape === "struct");
  for (const member of objects) member.fits = true;
  const names = objects[0]?.fields.filter((field) => !field.optional && field.choices).map((field) => field.name) ?? [];
  const tag = names.find((name) => {
    const seen = new Set();
    return objects.every((object) => {
      const field = object.fields.find((candidate) => candidate.name === name);
      if (!field?.choices || field.optional || field.choices.some((choice) => seen.has(choice))) return false;
      field.choices.forEach((choice) => seen.add(choice));
      return true;
    });
  });
  const used = new Set(["Unknown"]);
  for (const member of entry.members) {
    const object = entryOf(member.of);
    const field = object?.shape === "struct" ? object.fields.find((candidate) => candidate.name === tag) : undefined;
    if (field && field.choices.length > 1) (object.tags ??= new Map()).set(tag, field.choices);
    let variant = field && field.choices.length === 1 && field.literal !== undefined ? pascal(field.choices[0]) : member.hint;
    if (used.has(variant)) variant += "Shape";
    used.add(variant);
    member.variant = variant;
  }
}

// ---- Rust -------------------------------------------------------------------------------

const rust = (of) => {
  switch (of.k) {
    case "str": return "String";
    case "num": return "f64";
    case "bool": return "bool";
    case "any": return "Value";
    case "void": return "()";
    case "bytes": return "Bytes";
    case "list": return `Vec<${rust(of.of)}>`;
    case "map": return `Map<${rust(of.of)}>`;
    case "byId": return `ById<${rust(of.of)}>`;
    case "null": return `Option<${rust(of.of)}>`;
    case "name": return of.name;
  }
  throw new Error(of.k);
};
const borrowed = (of) => {
  const end = resolve(of);
  switch (end.k) {
    case "str": return "&str";
    case "num": return "f64";
    case "bool": return "bool";
    case "list": return `&[${rust(end.of)}]`;
    case "null": return `Option<${borrowed(end.of)}>`;
    default: return `&${rust(of)}`;
  }
};
const comment = (docs, indent = "") => {
  if (!docs) return "";
  const lines = docs.replace(/\{@link ([^}]+)\}/g, "`$1`").split("\n").map((line) => line.trim());
  // Brackets mean something to rustdoc, but not inside code.
  const plain = (text) => text.replace(/<[^>]+>/g, "`$&`").replace(/[[\]]/g, "\\$&");
  const shown = (line) => line.split("`").map((part, index, parts) => (index % 2 === 0 || index === parts.length - 1 ? plain(part) : part)).join("`");
  return lines.map((line) => `${indent}///${line ? ` ${shown(line)}` : ""}\n`).join("");
};
const str = (value) => JSON.stringify(value);

const HEADER = "// Written by gen/wire.mjs from ../../../src/shared and src/preload.ts. Change those, then run it again.\n";

/** Fields every shape of a union has, readable without matching on it. */
function shared(name, entry) {
  const objects = entry.members.map((member) => entryOf(member.of));
  if (objects.length < 2 || objects.some((object) => object?.shape !== "struct")) return "";
  let out = "";
  for (const field of objects[0].fields) {
    if (!field.of || field.literal !== undefined) continue;
    const same = objects.every((object) => object.fields.some((other) => other.name === field.name && other.of && other.literal === undefined && rust(other.of) === rust(field.of) && other.optional === field.optional));
    if (!same) continue;
    const arms = entry.members.map((member) => `            Self::${member.variant}(shape) => ${field.optional ? `shape.${snake(field.name)}.as_ref()` : `Some(&shape.${snake(field.name)})`},\n`).join("");
    out += `${comment(field.doc, "    ")}    pub fn ${snake(field.name)}(&self) -> Option<&${rust(field.of)}> {\n        match self {\n${arms}            Self::Unknown(_) => None,\n        }\n    }\n`;
  }
  return out ? `impl ${name} {\n${out}}\n` : "";
}

function printType(name, entry) {
  let out = comment(entry.doc);
  if (entry.shape === "alias") return `${out}pub type ${name} = ${rust(entry.of)};\n`;
  if (entry.shape === "words") {
    const used = new Set(["Unknown"]);
    const lines = entry.values.map((value) => {
      let variant = pascal(value);
      if (used.has(variant)) variant += "Word";
      used.add(variant);
      return `    ${variant} = ${str(value)},\n`;
    });
    return `words! {\n${comment(entry.doc, "    ")}    ${name} {\n${lines.map((line) => `    ${line}`).join("")}    }\n}\n`;
  }
  if (entry.shape === "union") {
    return `one_of! {\n${comment(entry.doc, "    ")}    ${name} {\n${entry.members.map((member) => `        ${member.variant}(${rust(member.of)}),\n`).join("")}    }\n}\n${shared(name, entry)}`;
  }
  const tag = entry.fields.find((field) => field.literal !== undefined && !field.optional);
  const fields = entry.fields.filter((field) => field !== tag);
  out += "#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]\n";
  // What an older service or an old chat leaves out was undefined to the page. It must not cost the rest of the message.
  const attrs = ["default"];
  const plain = fields.filter((field) => camel(bare(field.name)) === field.name);
  if (plain.some((field) => bare(field.name) !== field.name)) attrs.push('rename_all = "camelCase"');
  if (tag) attrs.push(`tag = ${str(tag.name)}`, `rename = ${str(tag.literal)}`);
  out += `#[serde(${attrs.join(", ")})]\n`;
  out += `pub struct ${name} {\n`;
  for (const field of fields) {
    out += comment(field.doc, "    ");
    const serde = [];
    if (!plain.includes(field)) serde.push(`rename = ${str(field.name)}`);
    let of = field.of;
    let type = of ? rust(of) : "String";
    if (field.optional) {
      if (of?.k === "null") serde.push('default', 'with = "crate::json::maybe_null"', 'skip_serializing_if = "Option::is_none"');
      else if (of?.k === "any") serde.push('default', 'deserialize_with = "crate::json::even_null"', 'skip_serializing_if = "Option::is_none"');
      else serde.push('default', 'skip_serializing_if = "Option::is_none"');
      type = `Option<${type}>`;
    }
    if (serde.length > 0) out += `    #[serde(${serde.join(", ")})]\n`;
    out += `    pub ${snake(field.name)}: ${type},\n`;
  }
  if (entry.rest) out += "    /// Whatever else it has.\n    #[serde(flatten)]\n    pub rest: Map<Value>,\n";
  out += "}\n";
  if (entry.fits) {
    const tags = new Map(entry.tags ?? []);
    if (tag) tags.set(tag.name, [tag.literal]);
    const required = entry.fields.filter((field) => !field.optional && field !== tag && !(field.of?.k === "null")).map((field) => field.name);
    out += `fits! { ${name}, tags: [${[...tags].map(([key, values]) => `(${str(key)}, &[${values.map(str).join(", ")}])`).join(", ")}], needs: [${required.map(str).join(", ")}], knows: [${entry.fields.map((field) => str(field.name)).join(", ")}] }\n`;
  }
  return out;
}

// Literal fields that are no tag (a second one, or an optional one) are words of their own.
for (const [name, entry] of [...types]) {
  if (entry.shape !== "struct") continue;
  const tag = entry.fields.find((field) => field.literal !== undefined && !field.optional);
  for (const field of entry.fields) {
    if (field.literal !== undefined && field !== tag) field.of = wordList([field.literal], `${name}${pascal(field.name)}`, `literal:${name}.${field.name}`, entry.file);
  }
}

const groups = Map.groupBy([...types], ([, entry]) => entry.file);
let typesRs = `${HEADER}#![allow(clippy::large_enum_variant, clippy::doc_lazy_continuation)]\n\nuse crate::json::{Bytes, Map};\nuse serde::{Deserialize, Serialize};\nuse serde_json::Value;\n`;
for (const file of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
  typesRs += `\n// ---- ${file || "Derived from other types"} ----\n`;
  for (const [name, entry] of groups.get(file)) typesRs += `\n${printType(name, entry)}`;
}

/** An argument of invoke() as steps of `Args`. */
function argument(node, params, target) {
  const param = (name) => params.find((candidate) => candidate.name === name);
  const put = (key, name) => `.${param(name).optional ? "put_some" : "put"}(${str(key)}, ${argName(name)})`;
  const properties = (object) => object.properties.map((property) => {
    if (kind(property) === "ShorthandPropertyAssignment") return put(property.name.text, property.name.text);
    if (kind(property) === "SpreadAssignment") {
      const found = /^\.\.\.\((\w+)(?: !== undefined)? \? \{ (.*) \} : \{\}\)$/.exec(text(property));
      if (!found) throw new Error(text(property));
      if (found[2] === found[1]) return put(found[1], found[1]);
      if (found[2] === `${found[1]}: true`) return `.put_some(${str(found[1])}, ${argName(found[1])}.filter(|on| *on))`;
      throw new Error(text(property));
    }
    const value = property.initializer;
    const key = property.name.text;
    if (kind(value) === "Identifier") return put(key, value.text);
    if (kind(value) === "TrueKeyword") return `.put(${str(key)}, true)`;
    const isTrue = /^(\w+) === true$/.exec(text(value));
    if (isTrue) return `.put(${str(key)}, ${param(isTrue[1]).optional ? `${argName(isTrue[1])} == Some(true)` : argName(isTrue[1])})`;
    if (/getPathForFile/.test(text(value))) return `.put(${str(key)}, folders)`;
    throw new Error(`${target}: ${text(value)}`);
  }).join("");
  if (kind(node) === "Identifier") return param(node.text).optional ? `.with_some(${argName(node.text)})` : `.with(${argName(node.text)})`;
  if (kind(node) === "ObjectLiteralExpression") return `.object(|object| object${properties(node)})`;
  const either = /^(\w+) !== undefined \? \{ \1 \} : \{\}$/.exec(text(node));
  if (either) return `.object(|object| object${put(either[1], either[1])})`;
  throw new Error(`${target}: ${text(node)}`);
}
const argName = (name) => snake(name);

let callsRs = `${HEADER}#![allow(clippy::too_many_arguments)]\n\nuse crate::bridge::{Args, Subscription};\nuse crate::json::{ById, Bytes, Map};\nuse crate::klein::{Does, Klein, Method, Reply};\nuse crate::types::*;\nuse serde_json::Value;\n\n/// Every method of KleinApi, by its name in preload.ts.\npub const METHODS: &[Method] = &[\n`;
for (const call of calls) callsRs += `    Method { name: ${str(call.path)}, does: Does::${pascal(call.does)}, channel: ${str(call.channel)} },\n`;
callsRs += "];\n\nimpl Klein {\n";
const answer = (of) => (resolve(of).k === "void" ? "()" : rust(of));
for (const call of calls) {
  if (SPECIAL[call.path]?.skip) continue;
  callsRs += comment(call.member.doc, "    ");
  if (call.does === "event") {
    callsRs += `    pub fn ${call.rust}(&self, listener: impl Fn(${rust(call.payload)}) + Send + Sync + 'static) -> Subscription {\n        self.listen(${str(call.channel)}, listener)\n    }\n\n`;
    continue;
  }
  const params = call.params.map((param) => `, ${argName(param.name)}: ${param.optional ? `Option<${borrowed(param.of)}>` : borrowed(param.of)}`).join("");
  const args = `Args::new()${[...call.node.arguments].slice(1).map((node) => argument(node, call.params, call.path)).join("")}`;
  const unit = call.does === "call" && resolve(call.answer).k === "void";
  callsRs += call.does === "send"
    ? `    pub fn ${call.rust}(&self${params}) {\n        self.tell(${str(call.channel)}, ${args});\n    }\n\n`
    : `    pub fn ${call.rust}(&self${params}) -> Reply<${answer(call.answer)}> {\n        self.${unit ? "ask_done" : "ask"}(${str(call.channel)}, ${args})\n    }\n\n`;
}
for (const call of machineCalls) {
  const unit = resolve(call.answer).k === "void";
  const empty = call.params.k === "any";
  callsRs += comment(call.doc ?? `\`machines.call(${str(call.action)}, …)\``, "    ");
  callsRs += `    pub fn machines_${bare(call.action)}(&self${empty ? "" : `, params: ${borrowed(call.params)}`}) -> Reply<${answer(call.answer)}> {\n        self.${unit ? "ask_done" : "ask"}("machines:call", Args::new().with(${str(call.action)})${empty ? ".object(|object| object)" : ".with(params)"})\n    }\n\n`;
}
callsRs = `${callsRs.trimEnd()}\n}\n`;

// ---- Samples ----------------------------------------------------------------------------

let blobs = [];
function sample(of, full, depth = 0) {
  switch (of.k) {
    case "str": return full ? "wörds" : "";
    case "num": return full ? 1_700_000_000_123 : 0.5;
    case "bool": return full;
    case "any": return full ? { any: [1, null, "x"] } : null;
    case "void": return null;
    case "bytes": return Uint8Array.from(full ? [1, 2, 255] : []);
    case "list": return full ? [sample(of.of, depth < 1, depth + 1)] : [];
    case "map": return full ? { "some key": sample(of.of, depth < 1, depth + 1) } : {};
    case "byId": return full ? [[7, sample(of.of, true, depth + 1)]] : [];
    case "null": return full ? sample(of.of, depth < 1, depth + 1) : null;
  }
  const entry = types.get(of.name);
  if (entry.shape === "alias") return sample(entry.of, full, depth);
  if (entry.shape === "words") return full ? entry.values.at(-1) : entry.values[0];
  if (entry.shape === "union") return sample(entry.members[full ? entry.members.length - 1 : 0].of, full, depth);
  const out = {};
  for (const field of entry.fields) {
    if (field.optional && (!full || depth > 3)) continue;
    out[field.name] = field.literal ?? sample(field.of, full && depth < 3, depth + 1);
  }
  if (entry.tags) for (const [key, values] of entry.tags) out[key] = values.at(-1);
  return out;
}
/** As the connection sends it: bytes as `{"$blob": i}`. */
function wire(value) {
  if (value instanceof Uint8Array) return { $blob: blobs.push([...value]) - 1 };
  if (Array.isArray(value)) return value.map(wire);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).map(([key, entry]) => [key, wire(entry)]));
  return value;
}
const packed = (value) => { blobs = []; const json = wire(value); return { json, blobs }; };

const typeSamples = {};
for (const [name, entry] of types) {
  const of = named(name);
  if (resolve(of).k === "void") continue;
  const found = [packed(sample(of, true)), packed(sample(of, false))];
  if (entry.shape === "union") for (const member of entry.members) found.push(packed(sample(member.of, true)), packed(sample(member.of, false)));
  if (entry.shape === "words") for (const value of entry.values) found.push(packed(value));
  // Null is a value of its own in an optional field that may be null.
  if (entry.shape === "struct") for (const field of entry.fields) {
    if (field.optional && field.of?.k === "null") found.push(packed({ ...sample(of, false), [field.name]: null }));
  }
  const seen = new Set();
  typeSamples[name] = found.filter((one) => { const key = JSON.stringify(one); return !seen.has(key) && seen.add(key); });
}

// The real preload, with a renderer that only writes down what it is asked.
const sent = [];
const handlers = [];
const code = api.transpileModule(preload.text, { fileName: "preload.ts", compilerOptions: { target: 99, module: 99 } }).outputText.replace(/^import .*$/gm, "");
let exposed;
new Function("ipcValue", "contextBridge", "ipcRenderer", "webFrame", "webUtils", "process", code)(
  (reply) => reply,
  { exposeInMainWorld: (_name, made) => { exposed = made; } },
  {
    invoke: (channel, ...args) => { sent.push({ does: "call", channel, args }); return Promise.resolve(); },
    send: (channel, ...args) => { sent.push({ does: "send", channel, args }); },
    on: (channel, handler) => { handlers.push({ channel, handler }); },
    removeListener: () => {},
  },
  {}, { getPathForFile: (file) => file }, { platform: "linux" },
);
const methodOf = (path) => path.split(".").reduce((object, name) => object[name], exposed);
const callSamples = [];
function record(path, args, rustArgs = args) {
  sent.length = 0;
  methodOf(path)(...args);
  const [only] = sent;
  const given = packed(rustArgs.map((arg) => (arg === undefined ? null : arg)));
  const expected = [...only.args];
  while (expected.length > 0 && expected.at(-1) === undefined) expected.pop();
  const made = packed(expected);
  return { channel: only.channel, does: only.does, given, sent: made };
}
let testRs = `${HEADER}//! Each wrapper sends what the real preload.ts sent for the same arguments (fixtures/calls.json).\n#![allow(clippy::too_many_lines)]\n\nmod common;\nuse common::{Case, check_event};\nuse klein_wire::*;\nuse serde_json::Value;\n\nfn dispatch(klein: &Klein, case: &Case) {\n    match case.method.as_str() {\n`;
for (const call of calls) {
  if (call.does === "event" || SPECIAL[call.path]?.skip) continue;
  for (const full of [true, false]) {
    const args = call.params.map((param) => (param.optional && !full ? undefined : sample(param.of, full)));
    callSamples.push({ method: call.path, ...record(call.path, args) });
  }
  const given = call.params.map((param, index) => {
    const end = resolve(param.of);
    const owned = rust(param.of);
    const get = `case.arg::<${param.optional ? `Option<${owned}>` : owned}>(${index})`;
    if (param.optional) return end.k === "null" ? null : `${get}${["num", "bool"].includes(end.k) ? "" : end.k === "str" || end.k === "list" ? ".as_deref()" : ".as_ref()"}`;
    if (end.k === "null") { const inner = resolve(end.of); return `${get}${["num", "bool"].includes(inner.k) ? "" : inner.k === "str" || inner.k === "list" ? ".as_deref()" : ".as_ref()"}`; }
    return ["num", "bool"].includes(end.k) ? get : `&${get}`;
  });
  // Optional and nullable: the sample without it leaves it out, the other one gives it.
  for (const [index, param] of call.params.entries()) if (given[index] === null) given[index] = `case.arg::<Option<${rust(param.of.of)}>>(${index})${["str", "list"].includes(resolve(param.of.of).k) ? ".as_deref()" : ".as_ref()"}.map(Some)`;
  testRs += `        ${str(call.path)} => ${call.does === "call" ? "drop(" : ""}klein.${call.rust}(${given.join(", ")})${call.does === "call" ? ")" : ""},\n`;
}
for (const call of machineCalls) {
  for (const full of [true, false]) {
    const params = call.params.k === "any" ? {} : sample(call.params, full);
    callSamples.push({ method: `machines.call/${call.action}`, ...record("machines.call", [call.action, params], [params]) });
  }
  testRs += `        ${str(`machines.call/${call.action}`)} => drop(klein.machines_${bare(call.action)}(${call.params.k === "any" ? "" : `&case.arg::<${rust(call.params)}>(0)`})),\n`;
}
testRs += `        other => panic!("no wrapper is called for {other}"),\n    }\n}\n\n#[test]\nfn every_call_sends_what_preload_sends() {\n    common::check_calls(dispatch);\n}\n\n#[test]\nfn every_event_reaches_its_listener() {\n`;
for (const call of calls) {
  if (call.does !== "event" || SPECIAL[call.path]?.skip) continue;
  handlers.length = 0;
  methodOf(call.path)(() => {});
  const payloads = [packed(sample(call.payload, true)), packed(sample(call.payload, false))];
  callSamples.push({ method: call.path, channel: handlers[0].channel, does: "event", payloads });
  testRs += `    check_event(${str(call.path)}, |klein, heard| klein.${call.rust}(move |payload| heard(&payload)));\n`;
}
testRs += "}\n";

let typesTest = `${HEADER}//! Every type reads a sample of itself and writes the same back (fixtures/types.json).\n\nmod common;\nuse common::round_trip;\nuse klein_wire::*;\n\n#[test]\nfn every_type_reads_and_writes_the_same_json() {\n`;
for (const name of Object.keys(typeSamples)) typesTest += `    round_trip::<${name}>(${str(name)});\n`;
typesTest += "}\n";

// ---- Write ------------------------------------------------------------------------------

const rustfmt = (code) => execFileSync("rustfmt", ["--edition", "2024",], { input: code, encoding: "utf8", maxBuffer: 1 << 28 });
const lines = (entries) => `[\n${entries.map((entry) => JSON.stringify(entry)).join(",\n")}\n]\n`;
const files = {
  "src/types.rs": rustfmt(typesRs),
  "src/calls.rs": rustfmt(callsRs),
  "tests/calls.rs": rustfmt(testRs),
  "tests/types.rs": rustfmt(typesTest),
  "tests/fixtures/calls.json": lines(callSamples),
  "tests/fixtures/types.json": `{\n${Object.entries(typeSamples).map(([name, samples]) => `${str(name)}: ${JSON.stringify(samples)}`).join(",\n")}\n}\n`,
};
api.close();
let stale = 0;
for (const [path, content] of Object.entries(files)) {
  const target = join(crate, path);
  const old = existsSync(target) ? readFileSync(target, "utf8") : undefined;
  if (old === content) continue;
  stale += 1;
  if (process.argv.includes("--check")) console.error(`${path} is out of date`);
  else writeFileSync(target, content);
}
console.log(`${types.size} types, ${calls.length} methods, ${machineCalls.length} machine calls; ${stale} files ${process.argv.includes("--check") ? "out of date" : "written"}`);
if (stale > 0 && process.argv.includes("--check")) process.exitCode = 1;
