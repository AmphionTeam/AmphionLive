"""Compatibility routing policy. Native mode must not depend on this classification."""
import re

HOSTED_REALTIME_POLICY = (
    "你正在和用户自然对话。身份能力、闲聊、情感交流、常识解释、写作与复述直接简短回答，不调用delegate。"
    "实时天气、路线、新闻价格等外部信息，以及读取修改文件、执行命令、精确计算或翻译使用delegate。翻译仍按普通对话回复。"
    "用户说完前不要派活；实体听不清先确认，不猜地点日期。用户问能做什么时直接介绍能力，不执行任何任务。"
    "需要查询时自然说我查一下，不要向用户播报服务端、后台、Agent、派活、工具流程，不说我先不抢答。"
    "progress仅表示尚未完成，简短复述其中的等待话语，不添加查到了、马上就好或任何事实。"
    "最终结果返回后再答，保留未核实等限制；催问不重复执行。收到result stopped只说已停止，不再说我来看看或继续查询。"
    "用户主要通过听来获取信息，关键结论必须直接说完整，不说细节在屏幕上、请看屏幕或查看详情。"
    "天气用两三句口语播报天气现象、约数气温和降雨提醒，不念来源链接、模型术语或一串小数。"
)
PROGRESS_REQUEST = re.compile(
    r"(?:你)?(?:还在查吗|还在查询吗|还在处理吗|还在搜索吗|还在检索吗|查到了吗|查得怎么样了|查得怎么样|"
    r"查的怎么样了|查的怎么样|查得如何|查完了吗|查到没有|怎么还没查到|怎么还没查出来|"
    r"好了没|好了吗|做好了吗|完成了吗|有结果了吗|还没结果吗|现在有结果了吗|"
    r"进度怎么样|进展如何|现在进度怎么样|还要多久|还需要多久|要等多久|areyoustill(?:searching|working)|anyupdates|isitready)")


def hosted_turn_kind(text):
    """Conversation is the default; explicit external information and actions require tools."""
    value = re.sub(r"[\W_]+", "", text).casefold()
    if not value:
        return "direct"
    if PROGRESS_REQUEST.fullmatch(value):
        return "progress"
    if re.fullmatch(r"(?:请|帮我)?(?:取消|停止|停下|先停一下|停一下|别(?:再)?(?:查|搜|做|继续)了|"
                    r"不用(?:再)?(?:查|搜|做)了|不要(?:再)?(?:查|搜|做|继续)了|不用了|算了|不要继续|stop|cancel)"
                    r"(?:当前|这个|所有|正在运行的|刚才的)?(?:任务|查询|搜索|操作|工作)?(?:了|吧)?(?:谢谢)?", value):
        return "cancel"
    if re.fullmatch(r"(?:你好|您好|嗨|哈喽|早上好|早安|晚上好|晚安|谢谢|多谢|谢谢你|辛苦了|再见|拜拜|"
                    r"好的|好|好吧|嗯|嗯嗯|哦|知道了|明白了|收到|没事|不用谢|很高兴认识你|"
                    r"hello|hi|hey|thanks|thankyou|ok|okay|bye)+", value):
        return "direct"
    if re.fullmatch(r"(?:请问)?(?:你是谁|你叫什么|你叫什么名字|你能做什么|你可以做什么|你是谁你能做什么|你是谁能做什么|"
                    r"你是什么助手|你有什么功能|介绍一下你自己|你今天心情怎么样|你开心吗|"
                    r"你(?:会|能|可以)(?:查天气|查询天气|联网|搜索|写代码|翻译)(?:吗|么)|"
                    r"你不是有后端agent吗|再说一遍|重复一遍|再说一遍刚才的结论|whoareyou|whatcanyoudo)", value):
        return "direct"
    # Account memories remain handled by the model's existing memory tool.
    if re.match(r"(?:请|帮我)?(?:记住|忘记|记一下|remember|forget)", value):
        return "direct"
    if re.fullmatch(r"(?:请问)?你(?:会不会|能不能|可不可以|会|能|可以)(?:帮我)?"
                    r"(?:查(?:询)?(?:天气|资料)|联网|搜索|写代码|翻译|执行命令|运行程序|操作文件|做什么)(?:吗|么|呢)?", value):
        return "direct"
    if re.search(r"查一下|查下|帮我查|查询|搜索|搜一下|检索|联网查|查找|searchfor|lookupthe|checkthe", value):
        return "delegate"
    if re.search(r"天气|气温|下雨|预报|weather|forecast", value) and not re.search(
            r"什么是|为什么|原理|形成|解释|心情|真好|真差|不错|好热|喜欢|weathermeans", value):
        return "delegate"
    if re.search(r"(?:到|去).*(?:怎么走|怎么坐|路线|导航|交通方式|高铁|班车|车票)|"
                 r"(?:how.*get|route|directions).*(?:from|to)", value):
        return "delegate"
    if re.search(r"(?:最新|最近|现在|目前|今天|明天|这周|本周|实时|current|latest).*(?:"
                 r"新闻|政策|价格|股价|票价|余票|开门|营业|开通|开盘|汇率|路况|堵车|几点|几度|温度|票|news|price)|"
                 r"(?:官方指导价|售价|营业时间|最早一班|还有票|有货吗)", value):
        return "delegate"
    if re.search(r"(?:读取|查看|打开|修改|编辑|删除|创建|保存|下载|上传|列出).*(?:文件|目录|仓库|项目|readme|代码|文档)|"
                 r"运行|执行|安装|部署|编译|提交代码|拉取代码|跑测试|运行测试|"
                 r"(?:read|edit|delete|create|run|execute).*(?:file|readme|command|test)|"
                 r"(?:读取|修改|删除).*\.[a-z]{1,5}(?:$|文件)", value):
        return "delegate"
    if re.search(r"[0-9一二三四五六七八九十百千万零两]+(?:加|减|乘|除|plus|minus|times|dividedby)"
                 r"[0-9一二三四五六七八九十百千万零两]+", value) or re.search(r"\d\s*[+*/×÷-]\s*\d", text):
        return "delegate"
    if re.search(r"翻译|translate", value):
        return "delegate"
    return "direct"


def legacy_tool_payload(link, frame):
    """Compatibility-only task context. Native mode preserves the model's task text."""
    payload = dict(frame)
    cancelling = frame.get("arguments", {}).get("kind") == "cancel"
    if frame.get("name") == "delegate" and link.agent.credential and link.agent.credential[0] == "hosted" \
            and link.user_text and not cancelling:
        arguments = dict(frame["arguments"]) if isinstance(frame.get("arguments"), dict) else {}
        key = "text" if "text" in arguments else "task"
        payload["original_user_text"] = link.user_text
        arguments[key] = ("Original user request (preserve its language, entities and scope): " + link.user_text
                          + "\nDelegated context: " + str(arguments.get(key, ""))
                          + "\nRequired processing: Answer at the granularity requested. "
                          "For a route overview, the named cities or stations suffice: retrieve options immediately. "
                          "Do not require street addresses, transport preferences or a departure date for a general overview. "
                          "Exact navigation needs locations; dated schedules/availability need a date. "
                          "Only clarify when the actual requested subject cannot be identified (such as an unspecified car model/country). "
                          "If an ASR place/entity is unrecognizable, ask the user to confirm it; never silently replace it with a guessed city. "
                          "When clarification is essential, ONLY ask it; do not add remembered facts. "
                          "External factual questions (routes, hours, prices, policies, news, weather) require actual retrieval tools. "
                          "For exact calculations, run Python via bash and use the actual output; do not calculate mentally. "
                          "Stable knowledge and translation need no web search. Reply in the original user's language.")
        arguments[key] += ("\nNew independent request " + link.session_id + ":" + str(link.user_turn)
                           + ". Complete this request now; a previous answer is not completion. "
                           + "For current file contents, run read/bash AGAIN for this request, even if the same path "
                           + "or identical question appeared earlier. Files may have changed. "
                           + "Do not return an earlier tool result as current evidence.")
        payload["arguments"] = arguments
    return payload
