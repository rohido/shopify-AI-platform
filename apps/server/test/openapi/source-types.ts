import type { TypeNode } from 'typescript/unstable/ast';
import {
  isArrayTypeNode,
  isIdentifier,
  isParameterDeclaration,
  isParenthesizedTypeNode,
  isPropertySignatureDeclaration,
  isTypeOperatorNode,
  isTypeReferenceNode,
  isUnionTypeNode,
} from 'typescript/unstable/ast/is';
import {
  API,
  type Project,
  type Signature,
  SignatureKind,
  type Symbol as SourceSymbol,
  SymbolFlags,
  type Type,
  TypeFlags,
} from 'typescript/unstable/sync';

export type JsonSchema = Record<string, unknown>;

/** What a handler answers with: a JSON value, or something only the endpoint itself can describe. */
export type Answer = JsonSchema | 'NOTHING' | 'OTHER';

const PRIMITIVES: [TypeFlags, string][] = [
  [TypeFlags.String | TypeFlags.TemplateLiteral, 'string'],
  [TypeFlags.Number, 'number'],
  [TypeFlags.Boolean, 'boolean'],
  [TypeFlags.Null, 'null'],
];

/** Notes for developers inside comments: “(P12-03, D-068)”, “(…, D-026)”. */
const PLAN_REFERENCE = /\s*\([PD]\d*-\d[^)]*\)|,\s*[PD]\d*-\d+(?=\))/g;

const orNull = (schema: JsonSchema): JsonSchema =>
  typeof schema.type === 'string' && !schema.enum
    ? { ...schema, type: [schema.type, 'null'] }
    : { anyOf: [schema, { type: 'null' }] };

/**
 * Types of the API's handlers as JSON Schema, read from the source by TypeScript itself: answers are
 * plain TypeScript types (`@qa/core`), so there is no zod schema to take them from.
 */
export class SourceTypes {
  /** Every named type met so far, for `components.schemas`. */
  readonly named: Record<string, JsonSchema> = {};
  private readonly api: API;
  private readonly project: Project;
  private readonly controllers = new Map<string, Type>();

  constructor(
    serverDir: string,
    /** Folders whose types keep their name; anything else is written out where it is used. */
    private readonly ownSources: string[],
  ) {
    this.api = new API({ cwd: serverDir });
    const [project] = this.api
      .updateSnapshot({ openProjects: [`${serverDir}/tsconfig.json`] })
      .getProjects();
    if (!project) {
      throw new Error(`No TypeScript project in ${serverDir}`);
    }
    this.project = project;
    this.findControllers(`${serverDir}/src/`);
  }

  close(): void {
    this.api.close();
  }

  private findControllers(sources: string): void {
    const { program, checker } = this.project;
    for (const file of program.getSourceFileNames().filter((name) => name.startsWith(sources))) {
      const source = program.getSourceFile(file);
      const module = source?.text.includes('@Controller(')
        ? checker.getSymbolAtLocation(source)
        : undefined;
      for (const symbol of module ? checker.getExportsOfModule(module) : []) {
        this.controllers.set(symbol.name, checker.getDeclaredTypeOfSymbol(symbol));
      }
    }
  }

  private signature(controller: string, handler: string): Signature {
    const { checker } = this.project;
    const type = this.controllers.get(`${controller}Controller`);
    const method = type && checker.getPropertyOfType(type, handler);
    const methodType = method && checker.getTypeOfSymbol(method);
    const [signature] = methodType
      ? checker.getSignaturesOfType(methodType, SignatureKind.Call)
      : [];
    if (!signature) {
      throw new Error(`${controller}Controller.${handler} not found in the source`);
    }
    return signature;
  }

  answerOf(controller: string, handler: string): Answer {
    const { checker } = this.project;
    const returned = checker.getReturnTypeOfSignature(this.signature(controller, handler));
    const isPromise = returned?.getSymbol()?.name === 'Promise' && returned.isTypeReference();
    const type = isPromise ? checker.getTypeArguments(returned)[0] : returned;
    if (!type || (type.flags & TypeFlags.Void) !== 0) {
      return 'NOTHING';
    }
    const name = type.getSymbol()?.name;
    const isPage = (type.flags & TypeFlags.String) !== 0;
    return isPage || name === 'StreamableFile' || name === 'Observable'
      ? 'OTHER'
      : this.schemaOf(type);
  }

  /** The name of the type a handler's argument is declared with. */
  argumentName(controller: string, handler: string, index: number): string | null {
    const parameter = this.signature(controller, handler).getParameters()[index];
    const node = parameter && this.declaredType(parameter);
    return (node && this.writtenSymbol(node)?.name) ?? null;
  }

  private isOurs(symbol: SourceSymbol): boolean {
    return symbol.declarations.some(({ path }) =>
      this.ownSources.some((folder) => path.toLowerCase().startsWith(folder.toLowerCase())),
    );
  }

  /** The type a property or parameter is declared with, as it is written. */
  private declaredType(symbol: SourceSymbol): TypeNode | undefined {
    const node = symbol.valueDeclaration?.resolve(this.project);
    return node && (isPropertySignatureDeclaration(node) || isParameterDeclaration(node))
      ? node.type
      : undefined;
  }

  /** The type of ours a name stands for: `RunStatus`, but not `T` or `Paginated<T>`. */
  private writtenSymbol(node: TypeNode): SourceSymbol | null {
    const { checker } = this.project;
    if (!isTypeReferenceNode(node) || node.typeArguments?.length || !isIdentifier(node.typeName)) {
      return null;
    }
    const local = checker.getSymbolAtLocation(node.typeName);
    const symbol =
      local && (local.flags & SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(local) : local;
    const isType = symbol && (symbol.flags & (SymbolFlags.TypeAlias | SymbolFlags.Interface)) !== 0;
    return isType && this.isOurs(symbol) ? symbol : null;
  }

  /**
   * A property's schema, following how its type is written: TypeScript itself forgets that a list of
   * words was called `RunStatus`.
   */
  private written(node: TypeNode, type: Type): JsonSchema {
    const { checker } = this.project;
    if (isParenthesizedTypeNode(node) || isTypeOperatorNode(node)) {
      return this.written(node.type, type);
    }
    const symbol = this.writtenSymbol(node);
    if (symbol) {
      return this.reference(symbol.name, checker.getDeclaredTypeOfSymbol(symbol), symbol);
    }
    const present = checker.getNonNullableType(type) ?? type;
    if (isArrayTypeNode(node) && present.isTypeReference()) {
      const [item] = checker.getTypeArguments(present);
      return { type: 'array', items: item ? this.written(node.elementType, item) : {} };
    }
    if (isUnionTypeNode(node)) {
      const [only, ...others] = node.types.filter(
        (each) => (checker.getTypeFromTypeNode(each)?.flags ?? 0) !== TypeFlags.Null,
      );
      if (only && others.length === 0) {
        return orNull(this.written(only, present));
      }
    }
    return this.schemaOf(type);
  }

  private nameOf(type: Type): string | null {
    const alias = type.getAliasSymbol();
    const symbol = alias ?? (type.isObjectType() ? type.getSymbol() : undefined);
    const isNamed =
      symbol && (symbol.flags & (SymbolFlags.TypeAlias | SymbolFlags.Interface)) !== 0;
    if (!isNamed || !this.isOurs(symbol)) {
      return null;
    }
    const args = alias
      ? type.getAliasTypeArguments()
      : type.isTypeReference()
        ? this.project.checker.getTypeArguments(type)
        : [];
    return [symbol.name, ...args.map((arg) => this.nameOf(arg) ?? '')].join('');
  }

  private schemaOf(type: Type): JsonSchema {
    const name = this.nameOf(type);
    return name
      ? this.reference(name, type, type.getAliasSymbol() ?? type.getSymbol())
      : this.describe(type);
  }

  private reference(name: string, type: Type, symbol: SourceSymbol | undefined): JsonSchema {
    if (!this.named[name]) {
      // Set first: a type can contain itself.
      this.named[name] = {};
      this.named[name] = this.withComment(this.describe(type), symbol);
    }
    return { $ref: `#/components/schemas/${name}` };
  }

  private withComment(schema: JsonSchema, symbol: SourceSymbol | undefined): JsonSchema {
    const description = symbol
      ?.getDocumentationComment(this.project.checker)
      .replaceAll(PLAN_REFERENCE, '')
      .replaceAll(/\s+/g, ' ')
      .trim();
    return description ? { ...schema, description } : schema;
  }

  private describe(type: Type): JsonSchema {
    const { checker } = this.project;
    const primitive = PRIMITIVES.find(([flag]) => (type.flags & flag) !== 0);
    if (primitive) {
      return { type: primitive[1] };
    }
    if (type.isLiteralType()) {
      return { const: type.value };
    }
    if (type.isUnionType()) {
      return this.union(type.getTypes());
    }
    if (checker.isTupleType(type) && type.isTypeReference()) {
      const items = checker.getTypeArguments(type);
      return {
        type: 'array',
        prefixItems: items.map((item) => this.schemaOf(item)),
        minItems: items.length,
        maxItems: items.length,
      };
    }
    if (checker.isArrayType(type) && type.isTypeReference()) {
      const [item] = checker.getTypeArguments(type);
      return { type: 'array', items: item ? this.schemaOf(item) : {} };
    }
    // Anything else is `unknown`: whatever JSON can hold.
    return type.isObjectType() || type.isIntersectionType() ? this.object(type) : {};
  }

  private union(types: readonly Type[]): JsonSchema {
    const present = types.filter(({ flags }) => (flags & TypeFlags.Undefined) === 0);
    const rest = present.filter(({ flags }) => (flags & TypeFlags.Null) === 0);
    const nullable = rest.length < present.length;
    const literals = rest.flatMap((type) => (type.isLiteralType() ? [type.value] : []));
    const [kind, ...otherKinds] = new Set(literals.map((value) => typeof value));
    if (kind && kind !== 'boolean' && otherKinds.length === 0 && literals.length === rest.length) {
      return nullable
        ? { type: [kind, 'null'], enum: [...literals, null] }
        : { type: kind, enum: literals };
    }
    // TypeScript keeps `boolean` in a union as `true | false`.
    const isBoolean = literals.filter((value) => typeof value === 'boolean').length === 2;
    const schemas = [
      ...(isBoolean ? [{ type: 'boolean' }] : []),
      ...rest
        .filter((type) => !(isBoolean && type.isBooleanLiteralType()))
        .map((type) => this.schemaOf(type)),
    ];
    const [only, ...others] = schemas;
    if (only && others.length === 0) {
      return nullable ? orNull(only) : only;
    }
    return { anyOf: nullable ? [...schemas, { type: 'null' }] : schemas };
  }

  private object(type: Type): JsonSchema {
    const { checker } = this.project;
    const properties = checker.getPropertiesOfType(type);
    const [index] = checker.getIndexInfosOfType(type);
    const required = properties
      .filter(({ flags }) => (flags & SymbolFlags.Optional) === 0)
      .map(({ name }) => name);
    return {
      type: 'object',
      ...(properties.length > 0
        ? {
            properties: Object.fromEntries(
              properties.map((property) => [
                property.name,
                this.withComment(this.property(property), property),
              ]),
            ),
          }
        : {}),
      ...(required.length > 0 ? { required } : {}),
      ...(index ? { additionalProperties: this.schemaOf(index.valueType) } : {}),
    };
  }

  private property(property: SourceSymbol): JsonSchema {
    const type = this.project.checker.getTypeOfSymbol(property);
    if (!type) {
      return {};
    }
    const node = this.declaredType(property);
    return node ? this.written(node, type) : this.schemaOf(type);
  }
}
