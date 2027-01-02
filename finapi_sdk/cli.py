"""Command-line access to FinAPI quotes, historical bars and account usage."""

import argparse
import json
import os
import sys

import httpx

from .client import DEFAULT_BASE_URL, FinAPIClient, FinAPIError


def main(argv=None) -> int:
    # Accept --base-url on either side of the subcommand without resetting it.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument(
        "--base-url", default=argparse.SUPPRESS, help="override FINAPI_BASE_URL for this request"
    )
    parser = argparse.ArgumentParser(
        prog="finapi",
        parents=[common],
        description=__doc__,
        epilog="Set FINAPI_API_KEY to authenticate.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    quote = commands.add_parser("quote", parents=[common], help="fetch one or more spot quotes")
    quote.add_argument("symbols", metavar="symbol", nargs="+")
    history = commands.add_parser("history", parents=[common], help="fetch historical bars")
    history.add_argument("symbol")
    history.add_argument("--interval", default="1d", help="bar interval (default: 1d)")
    history.add_argument("--limit", type=int, default=10, help="number of bars (default: 10)")
    commands.add_parser("usage", parents=[common], help="show account usage and remaining quota")
    args = parser.parse_args(argv)
    if args.command == "history" and args.limit < 1:
        history.error("--limit must be positive")

    base_url = getattr(args, "base_url", os.getenv("FINAPI_BASE_URL") or DEFAULT_BASE_URL)
    errors = (FinAPIError, httpx.RequestError, httpx.InvalidURL)
    if args.command == "quote" and len(args.symbols) > 1:
        quotes = []
        failed = False
        with FinAPIClient(base_url=base_url, api_key=os.getenv("FINAPI_API_KEY")) as api:
            for symbol in args.symbols:
                try:
                    quotes.append(api.quote(symbol))
                except errors as exc:
                    failed = True
                    print(f"finapi: {symbol}: {exc}", file=sys.stderr)
        print(json.dumps(quotes, indent=2, ensure_ascii=False))
        return 1 if failed else 0

    try:
        with FinAPIClient(base_url=base_url, api_key=os.getenv("FINAPI_API_KEY")) as api:
            if args.command == "quote":
                result = api.quote(args.symbols[0])
            elif args.command == "history":
                result = api.history(args.symbol, interval=args.interval, limit=args.limit)
            else:
                result = api.usage()
    except errors as exc:
        print(f"finapi: {exc}", file=sys.stderr)
        return 1

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
