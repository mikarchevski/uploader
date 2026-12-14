from backend.database import create_user

# Введи желаемые данные
username = input("Введи имя пользователя: ")
password = input("Введи пароль: ")

if create_user(username, password):
    print(f"✅ Пользователь '{username}' успешно создан!")
else:
    print(f"❌ Ошибка: пользователь '{username}' уже существует или произошла ошибка.")