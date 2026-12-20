/** WebDriver BiDi 远程值序列化与反序列化。 */

export function deserialize(remote) {
  if (!remote || typeof remote !== 'object') return remote;
  switch (remote.type) {
    case 'undefined':
      return undefined;
    case 'null':
      return null;
    case 'string':
    case 'boolean':
    case 'number':
    case 'bigint':
    case 'date':
    case 'regexp':
      return remote.value;
    case 'array':
      return (remote.value ?? []).map(deserialize);
    case 'set':
      return (remote.value ?? []).map(deserialize);
    case 'object':
    case 'map':
      return Object.fromEntries((remote.value ?? []).map(([key, value]) => [key, deserialize(value)]));
    case 'node':
      return { __node: true, sharedId: remote.sharedId, value: remote.value };
    case 'window':
      return { type: 'window', context: remote.value?.context };
    default:
      return remote.value ?? remote;
  }
}

export function serializeArg(value) {
  if (value && typeof value === 'object') {
    if (value.__node && value.sharedId) return { sharedId: value.sharedId };
    if (value.sharedId) return { sharedId: value.sharedId };
  }
  if (value === null) return { type: 'null' };
  if (value === undefined) return { type: 'undefined' };
  if (typeof value === 'string') return { type: 'string', value };
  if (typeof value === 'boolean') return { type: 'boolean', value };
  if (typeof value === 'number') return { type: 'number', value };
  if (Array.isArray(value)) return { type: 'array', value: value.map(serializeArg) };
  return { type: 'string', value: String(value) };
}
