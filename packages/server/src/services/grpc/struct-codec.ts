/**
 * The `google.protobuf.Struct` codec of the runner gRPC handlers. It lives in
 * `@funny/shared/runner-data-operations`, next to the data operation mappers
 * that decode the same values.
 */
export { decodeStruct, encodeStruct, type WireStruct } from '@funny/shared/runner-data-operations';
