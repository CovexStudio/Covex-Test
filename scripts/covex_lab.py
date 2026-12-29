#!/usr/bin/env python3
"""Read or prepare a bounded GetServerInfo protobuf message without a connection.

Only an unframed KaspadResponse is accepted. Operator-supplied bytes do not
establish a live session, target identity, active rules, genesis or freshness.
"""
import argparse
import json
import re
import sys

REVISION = "546fd3cde8b0d6c3204818e4ec6d19b0649c3297"
TARGETS = ("testnet-10", "testnet-14", "simnet")
MAX_BYTES = 8192
MAX_ID = (1 << 64) - 1
REQUEST = 1092
RESPONSE = 1093
ID = 101


class RecordError(ValueError):
    """Fixed diagnostic only. Never echo message contents."""


def require(condition, reason):
    if not condition:
        raise RecordError(reason)


def uint(value):
    require(type(value) is int and 0 <= value <= MAX_ID, "Integer outside uint64.")
    out = bytearray()
    while value >= 128:
        out.append((value & 127) | 128)
        value >>= 7
    out.append(value)
    return bytes(out)


def take_uint(data, cursor):
    start = cursor
    value = 0
    for shift in range(0, 70, 7):
        require(cursor < len(data), "Incomplete integer.")
        byte = data[cursor]
        cursor += 1
        value |= (byte & 127) << shift
        if byte < 128:
            require(value <= MAX_ID and data[start:cursor] == uint(value), "Non-canonical integer.")
            return value, cursor
    raise RecordError("Integer exceeds ten bytes.")


def fields(data, kinds):
    result = {}
    cursor = 0
    while cursor < len(data):
        tag, cursor = take_uint(data, cursor)
        number, kind = divmod(tag, 8)
        require(number in kinds and kinds[number] == kind, "Unexpected field, payload or wire type.")
        require(number not in result, "Duplicate field.")
        value, cursor = take_uint(data, cursor)
        if kind == 2:
            require(value <= len(data) - cursor, "Incomplete byte field.")
            end = cursor + value
            value = data[cursor:end]
            cursor = end
        result[number] = value
    return result


def checked_id(value):
    require(type(value) is int and 1 <= value <= MAX_ID, "Supply a positive uint64 request ID.")
    return value


def request_bytes(request_id):
    """Canonical protobuf fields for one empty GetServerInfo request."""
    return uint(ID << 3) + uint(checked_id(request_id)) + uint((REQUEST << 3) | 2) + b"\x00"


def inspect_response(data, target, request_id):
    require(target in TARGETS, "Choose an exact supported test network.")
    require(type(data) is bytes and 0 < len(data) <= MAX_BYTES, "Use a public response up to 8 KiB.")
    envelope = fields(data, {ID: 0, RESPONSE: 2})
    require(envelope.get(ID) == checked_id(request_id), "Request ID mismatch.")
    require(RESPONSE in envelope, "Expected a GetServerInfo response.")
    body = fields(envelope[RESPONSE], {1: 0, 2: 0, 3: 2, 4: 2, 5: 0, 6: 0, 7: 0, 1000: 2})
    require(1000 not in body, "The node reported an error.")
    require(body.get(4) == target.encode("ascii"), "The reported network differs from the selected target.")
    require(0 < body.get(1, 0) <= 0xffffffff and body.get(2, 0) <= 0xffffffff, "Check the RPC version.")
    require(re.fullmatch(rb"[0-9][0-9A-Za-z.+_-]{0,62}", body.get(3, b"")), "Expected a public node version.")
    require(body.get(5, 0) <= 1 and body.get(6, 0) <= 1, "Invalid node status.")
    return {
        "schema": "covex.test.node-wire.v1",
        "source": "provided-get-server-info",
        "schemaRevision": REVISION,
        "network": target,
        "requestId": str(request_id),
        "rpcApiVersion": body[1],
        "rpcApiRevision": body.get(2, 0),
        "serverVersion": body[3].decode("ascii"),
        "hasUtxoIndex": bool(body.get(5, 0)),
        "reportedSynced": bool(body.get(6, 0)),
        "virtualDaaScore": str(body.get(7, 0)),
        "providerConnected": False,
        "actionAuthorized": False,
        "liveVerified": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("operation", choices=("request-hex", "inspect-wire"))
    parser.add_argument("--target", choices=TARGETS, required=True)
    parser.add_argument("--id", required=True, help="Positive decimal request ID.")
    args = parser.parse_args()
    try:
        require(re.fullmatch(r"[1-9][0-9]{0,19}", args.id), "Supply a positive uint64 request ID.")
        request_id = checked_id(int(args.id))
        if args.operation == "request-hex":
            # The RPC request has no network field. The response is checked separately.
            print(request_bytes(request_id).hex())
        else:
            doc = inspect_response(sys.stdin.buffer.read(MAX_BYTES + 1), args.target, request_id)
            print(json.dumps(doc, separators=(",", ":"), sort_keys=True))
    except RecordError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
