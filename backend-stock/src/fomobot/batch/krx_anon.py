"""
KRX 정보데이터시스템 비로그인 조회 준비.

2026-12-25부터 KRX Data Marketplace 통계 화면은 회원가입·로그인 없이 조회된다. 같은 날
데이터 상품 구매 이력이 없는 회원 정보가 일괄 파기돼 포모봇 계정도 없어졌다.

pykrx(1.2.8)는 환경변수 KRX_ID/KRX_PW가 있으면 import 시점(pykrx.website.comm.webio)에
로그인하고, 세션이 없으면 요청할 때마다 다시 로그인을 시도한다. 없는 계정으로 매 요청
로그인을 시도하지 않도록, pykrx를 import하기 전에 이 프로세스의 환경에서만 두 변수를
지운다. Railway 서비스 변수는 그대로 둔다(정리는 사람이 판단).
환경변수가 없으면 pykrx는 쿠키 없는 새 requests 세션으로 조회한다.
"""

import os
import sys

KRX_CREDENTIAL_ENV = ("KRX_ID", "KRX_PW")


def use_krx_without_login() -> None:
    """pykrx가 KRX 로그인을 시도하지 않게 한다. 여러 번 불러도 된다.

    auth.build_krx_session의 기본 인자는 모듈 정의 시점의 환경변수를 읽으므로, pykrx를
    처음 import하기 전에 불러야 import 시점 로그인까지 막힌다. 이미 import된 뒤라면
    남은 세션만 비운다(이후 get_auth_session은 환경변수가 없어 None을 돌려준다).
    """
    for name in KRX_CREDENTIAL_ENV:
        os.environ.pop(name, None)

    auth = sys.modules.get("pykrx.website.comm.auth")
    if auth is not None:
        auth._auth_session = None
    webio = sys.modules.get("pykrx.website.comm.webio")
    if webio is not None:
        webio._session = None
