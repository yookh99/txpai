"""되돌리기 어려운 동작(발송, 결제, 삭제 등)을 버튼 이름으로 가려낸다."""
import re

_KO = "보내기|전송|발송|답장|결제|구매|주문|송금|이체|삭제|제거|탈퇴|해지|제출|게시|등록|승인|동의|예약|신청"
_EN = "send|reply|pay|payment|buy|purchase|order|checkout|transfer|delete|remove|submit|post|publish|confirm|approve|unsubscribe"
_RISKY = re.compile(rf"(?:{_KO})|\b(?:{_EN})\b", re.IGNORECASE)


class ToolError(Exception):
    """Claude에게 그대로 보여 줄 오류."""


def risky_word(label: str) -> str | None:
    # send_button, btnSend 같은 이름도 단어 단위로 나눈다.
    spaced = re.sub(r"(?<=[a-z])(?=[A-Z])|[_\-]+", " ", label)
    match = _RISKY.search(spaced)
    return match.group(0) if match else None


def require_safe(label: str, confirmed_tool: str) -> None:
    word = risky_word(label)
    if word:
        raise ToolError(
            f"실행하지 않았습니다. '{label[:80]}'은(는) 되돌리기 어려운 동작일 수 있습니다('{word}'). "
            f"누구에게 무엇을 하는지 사용자에게 알린 뒤 {confirmed_tool}을(를) 호출하세요."
        )
