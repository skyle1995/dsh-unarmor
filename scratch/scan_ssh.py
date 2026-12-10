#!/usr/bin/env python3
"""扫描指定网段中开放了 TCP 22 端口的主机。

用法:
    python3 scan_ssh.py                      # 默认扫 192.168.1.0/24 的 22 端口
    python3 scan_ssh.py 192.168.1.0/24 -p 22 --timeout 1 --workers 256 --banner
"""

import argparse
import ipaddress
import socket
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed


def check_port(ip: str, port: int, timeout: float) -> bool:
    """尝试与 ip:port 建立 TCP 连接，成功返回 True。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        return sock.connect_ex((ip, port)) == 0
    except OSError:
        return False
    finally:
        sock.close()


def grab_banner(ip: str, port: int, timeout: float) -> str:
    """读取对端第一行数据（SSH 服务会返回形如 SSH-2.0-OpenSSH_9.6 的标识）。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        sock.connect((ip, port))
        data = sock.recv(256)
        return data.decode("utf-8", "replace").strip().splitlines()[0]
    except (OSError, IndexError):
        return ""
    finally:
        sock.close()


def ip_sort_key(ip: str):
    """按数值大小排序 IP，避免 .0.10 排在 .0.2 前面。"""
    return tuple(int(part) for part in ip.split("."))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="扫描网段内开放指定 TCP 端口的主机")
    parser.add_argument("cidr", nargs="?", default="192.168.1.0/24", help="目标网段，默认 192.168.1.0/24")
    parser.add_argument("-p", "--port", type=int, default=22, help="目标端口，默认 22")
    parser.add_argument("-t", "--timeout", type=float, default=0.8, help="单次连接超时秒数，默认 0.8")
    parser.add_argument("-w", "--workers", type=int, default=256, help="并发线程数，默认 256")
    parser.add_argument("--banner", action="store_true", help="对开放端口读取服务标识")
    args = parser.parse_args(argv)

    try:
        network = ipaddress.ip_network(args.cidr, strict=False)
    except ValueError as exc:
        print(f"网段格式错误: {exc}", file=sys.stderr)
        return 2

    hosts = [str(host) for host in network.hosts()]
    print(f"扫描 {network} 共 {len(hosts)} 个地址，端口 {args.port} ...", file=sys.stderr)

    open_hosts = []
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = {pool.submit(check_port, ip, args.port, args.timeout): ip for ip in hosts}
        try:
            for future in as_completed(futures):
                if future.result():
                    open_hosts.append(futures[future])
        except KeyboardInterrupt:
            print("\n已中断，输出当前结果。", file=sys.stderr)
            pool.shutdown(wait=False, cancel_futures=True)

    open_hosts.sort(key=ip_sort_key)
    for ip in open_hosts:
        if args.banner:
            banner = grab_banner(ip, args.port, args.timeout)
            print(f"{ip}:{args.port}\t{banner}" if banner else f"{ip}:{args.port}")
        else:
            print(f"{ip}:{args.port}")

    print(f"共发现 {len(open_hosts)} 台主机开放 {args.port} 端口。", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
