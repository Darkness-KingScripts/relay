-- DarknessHub Loader
-- Troque pelos dados do seu serviço Railway.
local RELAY_URL = "https://SEU-APP.up.railway.app"
local RELAY_KEY = "COLOQUE_A_MESMA_SCRIPT_KEY_DO_RAILWAY"

local HttpService = game:GetService("HttpService")
local url = RELAY_URL .. "/script?key=" .. HttpService:UrlEncode(RELAY_KEY)

local ok, source = pcall(function()
    return game:HttpGet(url)
end)

if not ok or type(source) ~= "string" or source == "" or source:find('"bad_key"', 1, true) then
    warn("[DarknessHub] Não foi possível baixar o script. Verifique Relay URL e Script Key.")
    return
end

local compileOk, chunk = pcall(loadstring, source)
if not compileOk or type(chunk) ~= "function" then
    warn("[DarknessHub] O conteúdo recebido não pôde ser compilado.")
    return
end

local runOk, err = pcall(chunk)
if not runOk then
    warn("[DarknessHub] Erro ao iniciar: " .. tostring(err))
end
