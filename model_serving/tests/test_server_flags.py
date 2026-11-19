"""Server flags whose defaults decide what a deployment loads."""
import argparse

from amphionlive1.long_session import add_long_arguments


def parse(*argv):
    parser = argparse.ArgumentParser()
    add_long_arguments(parser)
    return parser.parse_args(list(argv))


def test_encoder_captions_and_idle_pause_by_default():
    args = parse()
    assert args.user_asr and args.idle_pause and not args.continuation and args.qwen_asr_url is None


def test_asr_and_idle_can_be_disabled_independently_of_continuation():
    args = parse('--no-user-asr', '--no-idle-pause', '--continuation', '--asr-language', 'zh-CN')
    assert not args.user_asr and not args.idle_pause and args.continuation and args.asr_language == 'zh-CN'
