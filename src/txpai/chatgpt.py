"""OpenAI API로 질문한다. ChatGPT 웹 로그인이 필요 없다."""
import json
import urllib.error
import urllib.request

from . import config
from .risk import ToolError

API = "https://api.openai.com/v1/responses"


def ask(prompt: str, previous_id: str = "", web_search: bool = False, url: str = API) -> str:
    key = config.get("openai_api_key")
    if not key:
        raise ToolError("OpenAI API 키가 없습니다. 사용자가 PC 터미널에서 'uv run txpai key'로 저장해야 합니다.")
    body = {"model": config.get("openai_model"), "input": prompt}
    if previous_id:
        body["previous_response_id"] = previous_id
    if web_search:
        body["tools"] = [{"type": "web_search"}]
    request = urllib.request.Request(url, json.dumps(body).encode(), {
        "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=600) as response:
            data = json.load(response)
    except urllib.error.HTTPError as error:
        try:
            detail = json.load(error)["error"]["message"]
        except (ValueError, KeyError, TypeError):
            detail = error.reason
        raise ToolError(f"OpenAI 오류 {error.code}: {detail}") from None
    except OSError as error:
        raise ToolError(f"OpenAI에 연결하지 못했습니다: {error}") from None
    text = "".join(part.get("text", "") for item in data.get("output", []) if item.get("type") == "message"
                   for part in item.get("content", []))
    return f"{text}\n\n[이어서 질문할 때 previous_id: {data['id']}]"
