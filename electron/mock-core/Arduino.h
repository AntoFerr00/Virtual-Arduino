#ifndef ARDUINO_H
#define ARDUINO_H

// Mock Arduino core: sketches are compiled natively and exchange pin states with the app's
// circuit simulation over stdin/stdout. The board is selected at compile time:
//   (default)             Arduino UNO Q             (ABX00162, STM32U585 MCU side)
//   -DBOARD_NANO_ESP32    Arduino Nano ESP32        (ABX00083, ESP32-S3)
//   -DBOARD_XIAO_ESP32C3  Seeed Studio XIAO ESP32C3 (ESP32-C3)
//   -DBOARD_ESP32S3 / -DBOARD_ESP32C3 / -DBOARD_ESP32   bare modules on a custom board
//   -DBOARD_ATMEGA328P    bare ATmega328P on a custom board, with the UNO pin numbers
// The ESP32 ones also get MOCK_ESP32: LEDC PWM, Serial0, the 12-bit ADC and the mock ESP32
// libraries (ESP32Servo.h, Preferences.h).

#include <string>
#include <iostream>
#include <chrono>
#include <thread>
#include <map>
#include <vector>
#include <mutex>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdarg>
#include <cstdlib>
#include <cstring>

#define HIGH 0x1
#define LOW  0x0

#define INPUT 0x0
#define OUTPUT 0x1
#define INPUT_PULLUP 0x2
#define INPUT_PULLDOWN 0x3

#define RISING 0x1
#define FALLING 0x2
#define CHANGE 0x3

#define DEC 10
#define HEX 16
#define OCT 8
#define BIN 2

#if defined(BOARD_NANO_ESP32) || defined(BOARD_XIAO_ESP32C3) || defined(BOARD_ESP32S3) || defined(BOARD_ESP32C3) || defined(BOARD_ESP32)
#define MOCK_ESP32
#endif

#if defined(BOARD_NANO_ESP32)
// ---- Arduino Nano ESP32 -------------------------------------------------------
#define ARDUINO_NANO_ESP32
#define ARDUINO_ARCH_ESP32
#define ESP32
// Digital pins by Arduino number (the Nano ESP32 default pin numbering)
#define D0 0
#define D1 1
#define D2 2
#define D3 3
#define D4 4
#define D5 5
#define D6 6
#define D7 7
#define D8 8
#define D9 9
#define D10 10
#define D11 11
#define D12 12
#define D13 13
#define SERIAL_8N1 0x800001c
#define LED_BUILTIN 13 // D13 (GPIO48), shared with the header pin
// Onboard RGB LED, active LOW (write LOW to light a colour)
#define LED_RED   14
#define LED_GREEN 15
#define LED_BLUE  16
// Analog inputs: A0-A7 are Arduino pins 17-24
#define A0 17
#define A1 18
#define A2 19
#define A3 20
#define A4 21
#define A5 22
#define A6 23
#define A7 24
#define ADC_DEFAULT_BITS 12
#elif defined(BOARD_XIAO_ESP32C3)
// ---- Seeed Studio XIAO ESP32C3 --------------------------------------------------
// Pins are ESP32-C3 GPIO numbers, as in the Arduino-ESP32 XIAO_ESP32C3 variant; D0-D10 name the
// header pins. The board has no user LED (its charge LED is not driven by the MCU).
#define ARDUINO_XIAO_ESP32C3
#define ARDUINO_ARCH_ESP32
#define ESP32
#define CONFIG_IDF_TARGET_ESP32C3 1
#define D0 2
#define D1 3
#define D2 4
#define D3 5
#define D4 6
#define D5 7
#define D6 21
#define D7 20
#define D8 8
#define D9 9
#define D10 10
// Analog inputs: only D0-D3 (GPIO2-5) reach the ADC
#define A0 2
#define A1 3
#define A2 4
#define A3 5
#define SDA 6
#define SCL 7
#define SCK 8
#define MISO 9
#define MOSI 10
#define SS 20
#define TX 21
#define RX 20
#define SERIAL_8N1 0x800001c
#define ADC_DEFAULT_BITS 12
#elif defined(BOARD_ESP32S3)
// ---- Bare modules: pins are GPIO numbers, default buses as in the Arduino-ESP32 "Dev Module"
// variants. They have no LED_BUILTIN: which pin has an LED depends on the board.
#define ARDUINO_ESP32S3_DEV
#define ARDUINO_ARCH_ESP32
#define ESP32
#define CONFIG_IDF_TARGET_ESP32S3 1
#define A0 1
#define A1 2
#define A2 3
#define A3 4
#define A4 5
#define A5 6
#define A6 7
#define A7 8
#define A8 9
#define A9 10
#define A10 11
#define A11 12
#define A12 13
#define A13 14
#define A14 15
#define A15 16
#define A16 17
#define A17 18
#define SDA 8
#define SCL 9
#define SS 10
#define MOSI 11
#define SCK 12
#define MISO 13
#define TX 43
#define RX 44
#define SERIAL_8N1 0x800001c
#define ADC_DEFAULT_BITS 12
#elif defined(BOARD_ESP32C3)
#define ARDUINO_ESP32C3_DEV
#define ARDUINO_ARCH_ESP32
#define ESP32
#define CONFIG_IDF_TARGET_ESP32C3 1
#define A0 0
#define A1 1
#define A2 2
#define A3 3
#define A4 4
#define A5 5
#define SDA 8
#define SCL 9
#define SCK 4
#define MISO 5
#define MOSI 6
#define SS 7
#define TX 21
#define RX 20
#define SERIAL_8N1 0x800001c
#define ADC_DEFAULT_BITS 12
#elif defined(BOARD_ESP32)
#define ARDUINO_ESP32_DEV
#define ARDUINO_ARCH_ESP32
#define ESP32
#define CONFIG_IDF_TARGET_ESP32 1
#define A0 36
#define A3 39
#define A4 32
#define A5 33
#define A6 34
#define A7 35
#define A10 4
#define A11 0
#define A12 2
#define A13 15
#define A14 13
#define A15 12
#define A16 14
#define A17 27
#define A18 25
#define A19 26
#define SDA 21
#define SCL 22
#define SS 5
#define MOSI 23
#define MISO 19
#define SCK 18
#define TX 1
#define RX 3
#define SERIAL_8N1 0x800001c
#define ADC_DEFAULT_BITS 12
#elif defined(BOARD_ATMEGA328P)
// ---- Bare ATmega328P ------------------------------------------------------------
// The app reports analog inputs as a share of VCC, the ADC's default reference.
#define ARDUINO_AVR_UNO
#define ARDUINO_ARCH_AVR
#define __AVR_ATmega328P__
#define LED_BUILTIN 13
#define A0 14
#define A1 15
#define A2 16
#define A3 17
#define A4 18
#define A5 19
#define A6 20
#define A7 21
#define SDA 18
#define SCL 19
#define SS 10
#define MOSI 11
#define MISO 12
#define SCK 13
#define ADC_DEFAULT_BITS 10
#else
// ---- Arduino UNO Q ------------------------------------------------------------
#define ARDUINO_UNO_Q
#define LED_BUILTIN 13

// MPU RGB LED 1 (Linux controlled usually, but we expose it for mock)
#define RGB1_R 141
#define RGB1_G 142
#define RGB1_B 160

// MPU RGB LED 2
#define RGB2_R 139
#define RGB2_G 140
#define RGB2_B 147

// MCU RGB LED 3 (PH10, PH11, PH12)
#define RGB3_R 210
#define RGB3_G 211
#define RGB3_B 212

// MCU RGB LED 4 (PH13, PH14, PH15)
#define RGB4_R 213
#define RGB4_G 214
#define RGB4_B 215

// Analog inputs (JANALOG): A0-A5 are digital pins 14-19
#define A0 14
#define A1 15
#define A2 16
#define A3 17
#define A4 18
#define A5 19
#define ADC_DEFAULT_BITS 10
#endif

typedef uint8_t byte;
typedef bool boolean;
typedef uint16_t word;
#define F(x) (x)
#define PROGMEM
#ifndef PI
#define PI 3.14159265358979323846
#endif
#define HALF_PI 1.57079632679489661923
#define TWO_PI 6.28318530717958647693
#define DEG_TO_RAD 0.017453292519943295769
#define RAD_TO_DEG 57.295779513082320877

using std::min;
using std::max;

// Core functions
void pinMode(uint8_t pin, uint8_t mode);
void digitalWrite(uint8_t pin, uint8_t val);
int digitalRead(uint8_t pin);
int analogRead(uint8_t pin);
uint32_t analogReadMilliVolts(uint8_t pin);
void analogReadResolution(int bits);
void analogWrite(uint8_t pin, int val);
void analogWriteResolution(int bits);
void tone(uint8_t pin, unsigned int frequency, unsigned long duration = 0);
void noTone(uint8_t pin);

#define digitalPinToInterrupt(p) (p)
void attachInterrupt(uint8_t interrupt, void (*isr)(), int mode);
void detachInterrupt(uint8_t interrupt);

void delay(unsigned long ms);
void delayMicroseconds(unsigned int us);
unsigned long millis();
unsigned long micros();

long map(long x, long inMin, long inMax, long outMin, long outMax);
template <typename T, typename L, typename H>
T constrain(T x, L low, H high) { return x < low ? (T)low : (x > high ? (T)high : x); }
long random(long howBig);
long random(long howSmall, long howBig);
void randomSeed(unsigned long seed);

// Sends one IPC_MSG line to the app (used by the mock libraries, e.g. Adafruit_NeoPixel).
void mockEmitIpc(const std::string& json);

#ifdef MOCK_ESP32
// ESP32 LEDC PWM (Arduino-ESP32 3.x pin-based API, plus the 2.x channel API)
bool ledcAttach(uint8_t pin, uint32_t freq, uint8_t resolution);
bool ledcWrite(uint8_t pinOrChannel, uint32_t duty);
bool ledcDetach(uint8_t pin);
uint32_t ledcSetup(uint8_t channel, uint32_t freq, uint8_t resolution);
void ledcAttachPin(uint8_t pin, uint8_t channel);
#endif

// Arduino String (subset)
class String : public std::string {
public:
    String() {}
    String(const char* s) : std::string(s ? s : "") {}
    String(const std::string& s) : std::string(s) {}
    explicit String(char c) : std::string(1, c) {}
    explicit String(int v, int base = DEC) : std::string(toBase((long)v, base)) {}
    explicit String(unsigned int v, int base = DEC) : std::string(toBase((long)v, base)) {}
    explicit String(long v, int base = DEC) : std::string(toBase(v, base)) {}
    explicit String(unsigned long v, int base = DEC) : std::string(toBase((long)v, base)) {}
    explicit String(double v, int decimals = 2) : std::string(fixed(v, decimals)) {}
    unsigned int length() const { return (unsigned int)size(); }
    long toInt() const { return std::atol(c_str()); }
    float toFloat() const { return (float)std::atof(c_str()); }
    int indexOf(char c, unsigned int from = 0) const { size_t p = find(c, from); return p == npos ? -1 : (int)p; }
    int indexOf(const std::string& s, unsigned int from = 0) const { size_t p = find(s, from); return p == npos ? -1 : (int)p; }
    String substring(unsigned int from) const { return from >= size() ? String() : String(substr(from)); }
    String substring(unsigned int from, unsigned int to) const { return from >= size() ? String() : String(substr(from, to > from ? to - from : 0)); }
    bool equals(const std::string& s) const { return *this == s; }
    void toUpperCase() { for (auto& ch : *this) ch = (char)toupper(ch); }
    void toLowerCase() { for (auto& ch : *this) ch = (char)tolower(ch); }
    void trim() { size_t a = find_first_not_of(" \t\r\n"); size_t b = find_last_not_of(" \t\r\n"); *this = a == npos ? String() : String(substr(a, b - a + 1)); }
    static std::string toBase(long v, int base);
    static std::string fixed(double v, int decimals);
};

// Serial mock. `Serial` (USB) prints to the app's Serial Monitor. The UART on D0/D1 (`Serial1`,
// and `Serial0` on the Nano ESP32) is not simulated: what is written there is dropped and nothing
// is ever received, so a receiver on D0/D1 stays silent.
class SerialMock {
public:
    explicit SerialMock(bool console = true) : console(console) {}
    void begin(unsigned long baudrate) {}
    void begin(unsigned long baudrate, uint32_t config, int8_t rxPin = -1, int8_t txPin = -1) {}
    void end() {}
    operator bool() const { return true; }
    int available() { return 0; }
    int read() { return -1; }
    int peek() { return -1; }
    void flush() {}

    size_t print(const char* s);
    size_t print(const std::string& s) { return print(s.c_str()); }
    size_t print(char c) { char b[2] = { c, 0 }; return print(b); }
    size_t print(int n, int base = DEC) { return print(String::toBase(n, base)); }
    size_t print(unsigned int n, int base = DEC) { return print(String::toBase((long)n, base)); }
    size_t print(long n, int base = DEC) { return print(String::toBase(n, base)); }
    size_t print(unsigned long n, int base = DEC) { return print(String::toBase((long)n, base)); }
    size_t print(double n, int decimals = 2) { return print(String::fixed(n, decimals)); }

    size_t println() { return print("\n"); }
    template <typename T> size_t println(const T& v) { size_t n = print(v); return n + println(); }
    template <typename T> size_t println(const T& v, int format) { size_t n = print(v, format); return n + println(); }

    size_t printf(const char* format, ...);
    size_t write(uint8_t c) { return print((char)c); }
    size_t write(const uint8_t* buf, size_t n) { for (size_t i = 0; i < n; i++) write(buf[i]); return n; }

private:
    bool console;
};

extern SerialMock Serial;
extern SerialMock Serial1;
#ifdef MOCK_ESP32
extern SerialMock Serial0;
#endif

#ifndef MOCK_ESP32
// Arduino_LED_Matrix Mock (UNO Q 8x13 matrix)
class Arduino_LED_Matrix {
private:
    uint8_t frameBufferUNO_Q[8][13];
public:
    Arduino_LED_Matrix();
    void begin();
    // Loads an 8x12 frame (standard Arduino R4 syntax)
    void loadFrame(const uint32_t buffer[3]);
    // Custom method for the 8x13 matrix
    void loadFrame8x13(const uint8_t frame[8][13]);
    void clear();
private:
    void sendIPC();
};
#endif

// User sketch functions
void setup();
void loop();

// Real main function
int main(int argc, char** argv);

#endif // ARDUINO_H
