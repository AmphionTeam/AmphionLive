"""Server flags whose defaults decide what a deployment loads."""
import argparse

from amphionlive1.long_session import add_long_arguments


def parse(*argv):
    parser = argparse.ArgumentParser()
    add_long_arguments(parser)
    return parser.parse_args(list(argv))


def test_no_asr_decoder_and_no_continuation_by_default():
    args = parse()
    assert args.user_asr is False and args.continuation is False


def test_captions_and_continuation_are_opt_in():
    args = parse('--user-asr', '--continuation', '--asr-language', 'zh-CN')
    assert args.user_asr and args.continuation and args.asr_language == 'zh-CN'
