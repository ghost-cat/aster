"""Verify the running Go -> Python -> model path without reading any secrets here."""
import json
import sys
import urllib.error
import urllib.request

origin = "http://127.0.0.1:4321"
def main():
    endpoint = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else origin
    request = urllib.request.Request(
        endpoint + "/api/agent",
        data=json.dumps({"action": "probe"}).encode(),
        headers={"Content-Type": "application/json", "Origin": origin, "Host": "127.0.0.1:4321"},
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=45) as response:
            for line in response:
                event = json.loads(line)
                if event["type"] == "error":
                    print(event["message"], file=sys.stderr)
                    return 1
                if event["type"] == "result":
                    result = event["value"]
                    print(" · ".join(result[k] for k in ("text", "model", "protocol", "engine")))
                    return 0
    except (OSError, ValueError, KeyError, urllib.error.URLError):
        print("无法检查。请先运行 ./asterctl status 和 ./asterctl logs studio agent", file=sys.stderr)
        return 1
    print("智能体没有返回完整结果。", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
