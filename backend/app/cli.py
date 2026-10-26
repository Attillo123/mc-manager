import argparse
import asyncio
import getpass

from sqlalchemy import select

from app.core.database import SessionFactory
from app.core.security import hash_password
from app.models.user import User


async def reset_admin_password(username: str, password: str) -> None:
    async with SessionFactory() as db:
        user = await db.scalar(select(User).where(User.username == username))
        if user is None:
            raise SystemExit(f"用户不存在: {username}")
        if user.role != "admin":
            raise SystemExit(f"用户不是管理员: {username}")
        user.password_hash = hash_password(password)
        await db.commit()


def main() -> None:
    parser = argparse.ArgumentParser(description="MC Manager maintenance commands")
    subparsers = parser.add_subparsers(dest="command", required=True)
    reset_parser = subparsers.add_parser("reset-admin-password", help="重置管理员密码")
    reset_parser.add_argument("--username", default="admin", help="管理员用户名，默认 admin")
    args = parser.parse_args()

    if args.command == "reset-admin-password":
        password = getpass.getpass("新密码（至少 8 位）: ")
        confirmation = getpass.getpass("再次输入新密码: ")
        if len(password) < 8:
            raise SystemExit("密码至少需要 8 位")
        if password != confirmation:
            raise SystemExit("两次输入的密码不一致")
        asyncio.run(reset_admin_password(args.username, password))
        print(f"管理员密码已重置: {args.username}")


if __name__ == "__main__":
    main()

