import argparse
import asyncio
import getpass

from sqlalchemy import select, text

from app.core.config import get_settings
from app.core.database import SessionFactory, engine
from app.core.security import hash_password
from app.models.user import User


async def reset_admin_password(username: str, password: str) -> None:
    if get_settings().auth_users_owner != 'python':
        raise SystemExit('Auth/users belongs to TypeScript; use the TypeScript maintenance tool')
    connection = None
    if engine.dialect.name == 'postgresql':
        connection = await engine.connect()
        if not await connection.scalar(text('SELECT pg_try_advisory_lock(736301, 3)')):
            await connection.close()
            raise SystemExit('Stop the auth/users writer before resetting the administrator')
    try:
        await _reset_admin_password(username, password)
    finally:
        if connection is not None:
            await connection.execute(text('SELECT pg_advisory_unlock(736301, 3)'))
            await connection.close()


async def _reset_admin_password(username: str, password: str) -> None:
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
        if get_settings().auth_users_owner != 'python':
            raise SystemExit('Auth/users belongs to TypeScript; use the TypeScript maintenance tool')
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

