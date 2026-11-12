"""Speech presentation of verified tool results and task progress."""
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
import re

def weather_voice_summary(body):
    """Recognize only the hosted weather tool's canonical, source-labelled answer."""
    if "\n来源：Open-Meteo（模型估算，非台站实测） https://api.open-meteo.com/v1/forecast?" not in body:
        return None
    match = re.fullmatch(
        r"(?P<city>[^\n（）]{1,100})（[^\n（）]+）(?P<date>\d{4}-\d{2}-\d{2})："
        r"(?:当前模型估算 (?P<current>-?\d+(?:\.\d+)?)℃，(?P<condition>[^；\n]+)；)?"
        r"当日最高 (?P<high>-?\d+(?:\.\d+)?)℃、最低 (?P<low>-?\d+(?:\.\d+)?)℃，"
        r"最高降水概率 (?P<rain>\d+(?:\.\d+)?)%。", body.split("\n", 1)[0])
    if not match:
        return None
    values = match.groupdict()
    try:
        target = date.fromisoformat(values["date"])
        high, low, rain = (Decimal(values[key]) for key in ("high", "low", "rain"))
        if high < low or not 0 <= rain <= 100:
            return None
    except (ValueError, ArithmeticError):
        return None
    degrees = lambda value: str(Decimal(value).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    if values["current"] is not None:
        condition = values["condition"]
        condition = {"小毛毛雨": "有毛毛雨", "毛毛雨": "有毛毛雨", "天气现象未提供": ""}.get(condition, condition)
        opening = f"{values['city']}今天{condition}，" if condition else f"{values['city']}，"
        opening += f"现在大约{degrees(values['current'])}度。"
        period = "今天"
    else:
        opening = f"{values['city']}{target.month}月{target.day}日的天气预报："
        period = "当天"
    summary = opening + f"{period}最低约{degrees(low)}度，最高约{degrees(high)}度。"
    if values["condition"] and re.search(r"雪|冰雹|冻", values["condition"]) and rain > 20:
        summary += "有雨雪天气，出门留意路况。"
    elif rain >= 50:
        summary += "降雨可能性较大，出门记得带伞。"
    elif rain > 20:
        summary += "有可能下雨，出门可以带把伞。"
    else:
        summary += "降雨概率较低。"
    return summary


def hosted_voice_result(text):
    """A finished Agent turn can be a clarification or unavailable answer, not a successful lookup."""
    status, separator, body = text.partition("\n")
    if status == "result done":
        summary = weather_voice_summary(body)
        if summary:
            return "result done\n" + summary
    if status in ("result done", "result failed", "result stopped") and separator:
        conclusion = re.split(r'\n(?:来源|复核时间|检索时间)：|\n(?:Sources:|Checked at:)', body, maxsplit=1)[0].strip()
        if conclusion and len(conclusion) <= 600 and not re.search(r'https?://', conclusion):
            # Keep provenance and audit timestamps in the task card, including on failure.
            text = status + "\n" + conclusion
    if text.startswith("result done\n"):
        body = text.partition("\n")[2]
        if re.match(r"(?:本次无法|本次结果未能完成可靠性核对|未能从来源中核实|无法取得|未找到这个城市|请告诉我.*城市|请先补充|需要先确认|"
                    r"could not|unable to|please (?:specify|provide|confirm))", body, re.I):
            return "result failed\n" + body
    return text


def waiting_phase(text):
    # These phrases come from the hosted guards, not arbitrary task titles or tool output.
    if "正在查询实时天气" in text:
        return "weather"
    if "正在查找相关来源" in text:
        return "search"
    if "正在阅读来源" in text:
        return "read"
    if "正在核对结果和信息适用范围" in text:
        return "verify"
    return "working"


WAITING_LINES = {
    "working": ("我还在处理，稍等一下。", "还需要一点时间，我会继续跟进。"),
    "weather": ("还在查询实时天气，我在等数据返回。", "天气查询还没结束，我会继续跟进。"),
    "search": ("还在查找相关来源，暂时没有最终结论。", "检索还在进行，我会继续跟进。"),
    "read": ("我还在看相关资料，暂时没有核实后的结论。", "我还在核对资料，稍等一下。"),
    "verify": ("还在核对结果，暂时不能下结论。", "核对还没结束，我会继续跟进。"),
}
