'use strict';

function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function tag(field, wireType) {
  return encodeVarint((field << 3) | wireType);
}

function encodeStringField(field, value) {
  const data = Buffer.from(String(value), 'utf8');
  return Buffer.concat([tag(field, 2), encodeVarint(data.length), data]);
}

function encodeBytesField(field, value) {
  const data = Buffer.from(value);
  return Buffer.concat([tag(field, 2), encodeVarint(data.length), data]);
}

function encodeMessageField(field, payload) {
  return Buffer.concat([tag(field, 2), encodeVarint(payload.length), payload]);
}

function encodeBoolField(field, value) {
  return Buffer.concat([tag(field, 0), encodeVarint(value ? 1 : 0)]);
}

function encodeRegionSimpleInfo({ name, title, type, dispatchUrl }) {
  return Buffer.concat([
    encodeStringField(1, name),
    encodeStringField(2, title),
    encodeStringField(3, type),
    encodeStringField(4, dispatchUrl),
  ]);
}

function buildQueryRegionList(regions, { clientSecretKey, clientCustomConfigEncrypted }) {
  const parts = [];
  for (const region of regions) {
    parts.push(encodeMessageField(2, encodeRegionSimpleInfo(region)));
  }
  parts.push(encodeBytesField(5, clientSecretKey));
  parts.push(encodeBytesField(6, clientCustomConfigEncrypted));
  parts.push(encodeBoolField(7, true));
  return Buffer.concat(parts);
}

function decodeFields(buffer) {
  const fields = [];
  let offset = 0;
  const readVarint = () => {
    let result = 0;
    let shift = 0;
    while (offset < buffer.length) {
      const byte = buffer[offset++];
      result |= (byte & 0x7f) << shift;
      if (!(byte & 0x80)) return result >>> 0;
      shift += 7;
    }
    throw new Error('truncated varint');
  };
  while (offset < buffer.length) {
    const key = readVarint();
    const field = key >>> 3;
    const wireType = key & 7;
    if (wireType === 0) {
      fields.push({ field, wireType, value: readVarint() });
    } else if (wireType === 2) {
      const len = readVarint();
      const value = buffer.subarray(offset, offset + len);
      offset += len;
      fields.push({ field, wireType, value });
    } else {
      throw new Error(`unsupported wire type ${wireType}`);
    }
  }
  return fields;
}

module.exports = {
  encodeVarint,
  encodeStringField,
  encodeBytesField,
  encodeMessageField,
  encodeBoolField,
  encodeRegionSimpleInfo,
  buildQueryRegionList,
  decodeFields,
};
