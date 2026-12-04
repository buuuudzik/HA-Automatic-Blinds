"""Expose dashboard state and controls to Home Assistant administrators."""

import asyncio

import aiohttp
import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.const import EVENT_HOMEASSISTANT_STOP


async def async_setup(hass, config):
    """Register authorized websocket commands backed by a local Unix socket."""
    connector = aiohttp.UnixConnector(
        path=hass.config.path(".automatic_blinds", "cards.sock")
    )
    session = aiohttp.ClientSession(
        connector=connector, timeout=aiohttp.ClientTimeout(total=12)
    )

    async def forward(connection, msg, method, path, payload=None):
        try:
            async with session.request(
                method, f"http://localhost{path}", json=payload
            ) as response:
                result = await response.json()
                if response.status >= 400:
                    connection.send_error(
                        msg["id"], "automatic_blinds_error", result["error"]
                    )
                    return
        except (aiohttp.ClientError, asyncio.TimeoutError, OSError, ValueError):
            connection.send_error(
                msg["id"], "automatic_blinds_unavailable",
                "Automatic Blinds is unavailable.",
            )
            return
        connection.send_result(msg["id"], result)

    @websocket_api.require_admin
    @websocket_api.websocket_command({"type": "automatic_blinds/status"})
    @websocket_api.async_response
    async def status(hass, connection, msg):
        await forward(connection, msg, "GET", "/view")

    @websocket_api.require_admin
    @websocket_api.websocket_command(
        {
            "type": "automatic_blinds/control",
            vol.Required("action"): vol.In(("arm", "lock")),
            vol.Required("data"): dict,
        }
    )
    @websocket_api.async_response
    async def control(hass, connection, msg):
        await forward(connection, msg, "POST", "/" + msg["action"], msg["data"])

    async def close_session(_event):
        await session.close()

    hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, close_session)
    websocket_api.async_register_command(hass, status)
    websocket_api.async_register_command(hass, control)
    return True
